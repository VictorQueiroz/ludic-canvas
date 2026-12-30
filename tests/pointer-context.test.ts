import { test } from 'vitest';
import assert from 'node:assert/strict';
import { RecordingRenderer } from '../src/platform/commands.ts';
import { createHeadlessHost } from '../src/platform/host.ts';
import { PointerRouter } from '../src/platform/pointer.ts';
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

function router(onPointerUp?: HostNode['props']['onPointerUp']) {
  const ctx: RuntimeContext = { layout, fonts: new FontBook(), textScale: 1, invalidate() {} };
  const root = view(ctx, {}, { x: 0, y: 0, w: 300, h: 100 });
  // A list row whose content tracks hover, as a tree row's does.
  const row = view(ctx, { onPress() {}, focusable: true, onPointerUp }, { x: 0, y: 0, w: 100, h: 20 }, root);
  view(ctx, { onHover() {} }, { x: 0, y: 0, w: 100, h: 20 }, row);
  // A text box with a pressable toggle inside, as the find widget's.
  const field = view(ctx, { role: 'textbox', focusable: true }, { x: 0, y: 30, w: 100, h: 20 }, root);
  view(ctx, { onPress() {} }, { x: 80, y: 0, w: 20, h: 20 }, field);
  // A resize sash with a hover child, and a disabled button.
  const sash = view(ctx, { cursor: 'col-resize', onPointerDown() {} }, { x: 120, y: 0, w: 10, h: 100 }, root);
  view(ctx, { onHover() {} }, { x: 0, y: 0, w: 10, h: 50 }, sash);
  view(ctx, { onPress() {}, disabled: true }, { x: 140, y: 0, w: 40, h: 20 }, root);
  // A press target that asks for the arrow, as a dismissing backdrop does.
  view(ctx, { onPress() {}, cursor: 'default' }, { x: 200, y: 0, w: 40, h: 20 }, root);
  const painter = new Painter();
  const batch = new RecordingRenderer();
  batch.begin(600, 200, 0);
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
  return new PointerRouter(painter, createHeadlessHost({ width: 300, height: 100 }));
}

test('a node shows its nearest ancestor cursor, as CSS inherits it', () => {
  const pointer = router();
  assert.equal(pointer.cursorAt(50, 10), 'pointer', 'hover content inside a pressable row');
  assert.equal(pointer.cursorAt(20, 40), 'text', 'a text box');
  assert.equal(pointer.cursorAt(90, 40), 'pointer', 'a button inside a text box');
  assert.equal(pointer.cursorAt(125, 20), 'col-resize', 'hover content inside a sash');
  assert.equal(pointer.cursorAt(150, 10), 'default', 'a disabled button');
  assert.equal(pointer.cursorAt(210, 10), 'default', 'an explicit arrow');
  assert.equal(pointer.cursorAt(280, 80), 'default', 'empty space');
});

test('release reports the captured pointer velocity and current modifiers, not the previous gesture', () => {
  const releases: number[][] = [];
  const pointer = router((e) =>
    releases.push([
      Math.round(e.velocityX ?? NaN),
      Math.round(e.velocityY ?? NaN),
      Number(e.metaKey),
      Number(e.shiftKey),
    ]),
  );
  function sample(timeStamp: number) {
    return {
      pointerId: 1,
      pointerType: 'mouse',
      x: 5 + timeStamp,
      y: 5 + timeStamp / 2,
      button: 0,
      buttons: 1,
      defaultPrevented: false,
      preventDefault() {},
      stopPropagation() {},
      timeStamp,
    };
  }
  pointer.pointerDown(sample(0));
  pointer.pointerMove(sample(10));
  pointer.pointerUp({ ...sample(20), metaKey: true, shiftKey: true });
  pointer.pointerDown(sample(0));
  pointer.pointerUp(sample(80));
  assert.deepEqual(releases, [
    [1000, 500, 1, 1],
    [0, 0, 0, 0],
  ]);
});
