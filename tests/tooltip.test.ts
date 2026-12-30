import { test } from 'vitest';
import assert from 'node:assert/strict';
import { RecordingRenderer } from '../src/platform/commands.ts';
import { createHeadlessHost } from '../src/platform/host.ts';
import { PlatformInput } from '../src/platform/input.ts';
import type { ImageProvider } from '../src/platform/contracts.ts';
import { FontBook } from '../src/gfx/font.ts';
import { HostNode, type RuntimeContext } from '../src/runtime/nodes.ts';
import { Painter } from '../src/runtime/paint.ts';

const layout = new Proxy({}, { get: () => () => 0 }) as RuntimeContext['layout'];
const textures: ImageProvider = { get: () => undefined } as unknown as ImageProvider;

function view(ctx: RuntimeContext, props: HostNode['props'], box: HostNode['box'], parent?: HostNode) {
  const node = new HostNode('view', props, ctx);
  node.box = box;
  if (parent) {
    node.parent = parent;
    parent.children.push(node);
  }
  return node;
}

function setup() {
  const ctx: RuntimeContext = { layout, fonts: new FontBook(), textScale: 1, invalidate() {} };
  const root = view(ctx, {}, { x: 0, y: 0, w: 200, h: 100 });
  const button = view(ctx, { onPress() {}, tooltip: 'Run' }, { x: 10, y: 10, w: 40, h: 20 }, root);
  // A pressable child without its own tooltip shows its parent's.
  view(ctx, { onPress() {} }, { x: 2, y: 2, w: 10, h: 10 }, button);
  view(ctx, { onPress() {}, disabled: true, tooltip: 'Needs addresses' }, { x: 60, y: 10, w: 40, h: 20 }, root);
  view(ctx, { onPress() {} }, { x: 110, y: 10, w: 40, h: 20 }, root);
  const painter = new Painter();
  const batch = new RecordingRenderer();
  batch.begin(400, 200, 0);
  painter.paint(root, {
    batch,
    textures,
    fonts: new FontBook(),
    dpr: 2,
    now: 0,
    time: 0,
    dt: 1 / 60,
    focusRing: '#0000ff',
    textColor: '#000000',
    emphasisColor: '#ff0000',
    reducedMotion: false,
  });
  batch.end();
  const host = createHeadlessHost({ width: 200, height: 100 });
  const router = new PlatformInput(painter, host, (callback) => callback());
  const at = (x: number, y: number) =>
    router.pointerMove({
      x,
      y,
      pointerId: 1,
      pointerType: 'mouse',
      button: -1,
      buttons: 0,
      defaultPrevented: false,
      preventDefault() {},
      stopPropagation() {},
    });
  const press = (x: number, y: number) =>
    router.pointerDown({
      x,
      y,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      defaultPrevented: false,
      preventDefault() {},
      stopPropagation() {},
    });
  return { ctx, host, button, router, at, press };
}

test('the innermost hovered box with a tooltip reports it with its box', () => {
  const { router, at } = setup();
  at(20, 20);
  assert.deepEqual(router.tooltips.getSnapshot(), { text: 'Run', x: 10, y: 10, width: 40, height: 20 });
  at(14, 14);
  assert.equal(router.tooltips.getSnapshot()?.text, 'Run', 'a child without one shows its parent’s');
  at(120, 20);
  assert.equal(router.tooltips.getSnapshot(), undefined);
});

test('a disabled box still shows its tooltip, as a browser shows a disabled button’s title', () => {
  const { router, at } = setup();
  at(70, 20);
  assert.equal(router.tooltips.getSnapshot()?.text, 'Needs addresses');
});

test('a press hides the tooltip until the pointer moves to another box', () => {
  const { router, at, press } = setup();
  let changes = 0;
  router.tooltips.subscribe(() => changes++);
  at(20, 20);
  press(20, 20);
  assert.equal(router.tooltips.getSnapshot(), undefined);
  at(30, 22);
  assert.equal(router.tooltips.getSnapshot(), undefined, 'moving within the pressed box keeps it hidden');
  router.pointerUp({
    x: 30,
    y: 22,
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    buttons: 0,
    defaultPrevented: false,
    preventDefault() {},
    stopPropagation() {},
  });
  at(70, 20);
  assert.equal(router.tooltips.getSnapshot()?.text, 'Needs addresses');
  at(20, 20);
  assert.equal(router.tooltips.getSnapshot()?.text, 'Run', 'it shows again after the pointer left and came back');
  assert.ok(changes >= 4);
});

test('leaving clears only that root and unchanged hovers retain snapshot identity', () => {
  const a = setup(),
    b = setup();
  a.at(20, 20);
  b.at(70, 20);
  const original = a.router.tooltips.getSnapshot();
  a.at(21, 21);
  assert.equal(a.router.tooltips.getSnapshot(), original);
  a.router.pointerLeave();
  assert.equal(a.router.tooltips.getSnapshot(), undefined);
  assert.equal(b.router.tooltips.getSnapshot()?.text, 'Needs addresses');
});

for (const action of ['disable', 'destroy'] as const) {
  test('a dismissal subscriber can ' + action + ' input before capture', () => {
    const { host, button, router, at, press } = setup();
    at(30, 20);
    let downs = 0;
    button.props.onPointerDown = () => downs++;
    router.tooltips.subscribe(() => {
      if (!router.tooltips.getSnapshot()) {
        if (action === 'disable') router.setEnabled(false);
        else router.destroy();
      }
    });
    const seen: (string | undefined)[] = [];
    router.tooltips.subscribe(() => seen.push(router.tooltips.getSnapshot()?.text));
    press(30, 20);
    assert.deepEqual(seen, [undefined]);
    assert.equal(host.hasPointerCapture(1), false);
    assert.equal(button.pressed, false);
    assert.equal(downs, 0);
    assert.equal(button.hovered, false);
    if (action === 'disable') {
      router.setEnabled(true);
      press(30, 20);
      assert.equal(host.hasPointerCapture(1), true);
      router.destroy();
      assert.equal(host.hasPointerCapture(1), false);
    }
  });
}

test('teardown during stationary refresh cannot reapply a cursor or publish stale snapshots', () => {
  const { host, button, router, at } = setup();
  at(30, 20);
  let cursors = 0;
  host.setCursor = () => cursors++;
  router.tooltips.subscribe(() => {
    if (router.tooltips.getSnapshot()) router.destroy();
  });
  const seen: (string | undefined)[] = [];
  router.tooltips.subscribe(() => seen.push(router.tooltips.getSnapshot()?.text));
  button.props.tooltip = 'Updated';
  router.afterPaint();
  assert.equal(cursors, 0);
  assert.equal(button.hovered, false);
  assert.deepEqual(seen, [undefined]);
});

test('one broken listener does not stop delivery, error reporting or release', () => {
  const { ctx, router, host, at, press } = setup();
  const errors: unknown[] = [];
  ctx.onError = (error) => errors.push(error);
  const failure = new Error('subscriber');
  router.tooltips.subscribe(() => {
    throw failure;
  });
  const seen: (string | undefined)[] = [];
  router.tooltips.subscribe(() => seen.push(router.tooltips.getSnapshot()?.text));
  at(30, 20);
  press(30, 20);
  assert.equal(host.hasPointerCapture(1), true);
  router.destroy();
  assert.equal(host.hasPointerCapture(1), false);
  assert.deepEqual(errors, [failure, failure]);
  assert.deepEqual(seen, ['Run', undefined]);
});
