import { test } from 'vitest';
import assert from 'node:assert/strict';
import { NativeScrollPresentation } from '../src/platform/native-scroll.ts';
import { FontBook } from '../src/gfx/font.ts';
import { HostNode, type RuntimeContext } from '../src/runtime/nodes.ts';
import type { Painter } from '../src/runtime/paint.ts';

const layout = new Proxy({}, { get: () => () => 0 }) as RuntimeContext['layout'];
const ctx: RuntimeContext = { layout, fonts: new FontBook(), textScale: 1, invalidate() {} };

function scroller(props: HostNode['props'], x: number) {
  const node = new HostNode('view', { style: { overflow: 'scroll' }, ...props }, ctx);
  node.box = node.abs = { x, y: 0, w: 100, h: 80 };
  node.contentHeight = 400;
  return node;
}

test('a scroller that pans sideways itself keeps its native vertical scroller', () => {
  const list = scroller({}, 0);
  const console = scroller({ onWheel() {}, wheelSideways: true }, 100);
  const custom = scroller({ onWheel() {} }, 200);
  let geometry: number[] = [];
  const presentation = new NativeScrollPresentation(
    (next) => (geometry = next),
    () => undefined,
    () => {},
  );
  presentation.prepare(list, [], { hitList: [list, console, custom] } as unknown as Painter);
  presentation.afterPaint();
  // Eight fields each: id, x, y, width, height, content height, offset and whether it pans sideways.
  assert.deepEqual(geometry, [list.id, 0, 0, 100, 80, 400, 0, 0, console.id, 100, 0, 100, 80, 400, 0, 1]);
  assert.ok(console.scrollDriver && list.scrollDriver && !custom.scrollDriver);
});

test('host offsets stretch paint without changing the logical range and detach when disabled', () => {
  const list = scroller({}, 0);
  let current = -20;
  const writes: number[][] = [];
  const sync: number[][] = [];
  const presentation = new NativeScrollPresentation(
    (g) => sync.push(g),
    () => current,
    (...args) => writes.push(args),
  );
  presentation.prepare(list, [], { hitList: [list] } as unknown as Painter);
  presentation.afterPaint();
  const driver = list.scrollDriver!;
  assert.equal(driver.getOffset(), -20);
  assert.equal(driver.elasticOffset?.(0), -20);
  current = 5;
  assert.ok(presentation.moved());
  driver.setExtent(900, 80);
  driver.setOffset(600);
  assert.deepEqual(writes, [[list.id, 600, 900]]);
  presentation.afterPaint();
  assert.equal(sync.length, 1);
  presentation.setEnabled(false);
  assert.equal(list.scrollDriver, undefined);
  assert.deepEqual(sync.at(-1), []);
  presentation.destroy();
});
