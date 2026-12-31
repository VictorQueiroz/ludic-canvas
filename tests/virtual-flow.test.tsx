import { readFile } from 'node:fs/promises';
import { StrictMode, useEffect, useState } from 'react';
import { expect, it, onTestFinished } from 'vitest';
import {
  createHeadlessHost,
  createPortableUI,
  FontBook,
  RecordingRenderer,
  createVirtualFlowHandle,
  VirtualFlow,
  View,
} from '../src/core.ts';
import type { ScrollPresentation } from '../src/runtime/presentation.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { Heights } from '../src/virtual/heights.ts';
import { present } from '../src/present.ts';

it('matches naive prefixes, visible intervals and surviving anchors after random updates', () => {
  let seed = 7;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * n);
  };
  const keys = Array.from({ length: 257 }, (_, i) => i),
    heights = keys.map(() => 1 + random(120));
  const tree = new Heights(keys, [...heights], 3, 7);
  for (let step = 0; step < 500; step++) {
    const i = random(keys.length);
    heights[i] = 1 + random(80);
    tree.measure(i, present(heights[i]));
    let y = 7;
    const tops = heights.map((h) => {
      const top = y;
      y += h + 3;
      return top;
    });
    expect(tree.total).toBe(y + 4);
    expect(tree.top(i)).toBe(tops[i]);
    const from = random(y - 5),
      to = from + 1 + random(500);
    const start = tops.findIndex((top, i) => top + present(heights[i]) > from);
    const end = tops.filter((t) => t < to).length;
    expect(tree.range(from, to)).toEqual({ start, end });
    const next = new Heights([...keys].reverse(), [...heights].reverse(), 4, 8, tree);
    const anchor = present(tree.anchor(from, next));
    expect(next.top(anchor.index) + anchor.within).toBe(
      8 + heights.slice(start + 1).reduce((sum, h) => sum + h + 4, 0) + from - present(tops[start]),
    );
  }
});
it('handles gaps, removal, empty data, invalidation and invalid input', () => {
  const old = new Heights(['a', 'b', 'c'], [10, 20, 30], 4, 2);
  old.measure(0, 20);
  const next = new Heights(['c', 'a'], [30, 10], 4, 2, old);
  expect(old.first(22)).toBe(1);
  expect(old.anchor(27, next)).toEqual({ index: 0, within: -23 });
  expect(next.total).toBe(58);
  next.invalidate();
  expect(next.total).toBe(48);
  expect(new Heights([], [], 0, 0).range(0, 100)).toEqual({ start: 0, end: 0 });
  expect(() => new Heights([1, 1], [1, 1], 0, 0)).toThrow('Duplicate');
  expect(() => new Heights([1], [0], 0, 0)).toThrow('positive');
});

const keyOf = (n: number) => n;
async function fixture(estimate = 40, height = 200, presentation?: ScrollPresentation) {
  let now = 0;
  const host = createHeadlessHost({ width: 320, height }, { clock: { now: () => now } });
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const ui = createPortableUI({
    host,
    layout,
    fonts: new FontBook(),
    renderer: new RecordingRenderer(),
    profile: true,
    presentation,
  });
  onTestFinished(() => ui.destroy());
  const handle = createVirtualFlowHandle();
  expect(handle.scrollToIndex(0)).toBe(false);
  let update = (_items: number[]) => {};
  let ready = () => {};
  const committed = () =>
    new Promise<void>((resolve) => {
      ready = resolve;
    });
  function App() {
    const [items, set] = useState(() => Array.from({ length: 100000 }, (_, i) => i));
    useEffect(() => {
      update = set;
      ready();
    });
    return (
      <VirtualFlow
        label="Reading"
        items={items}
        getItemKey={keyOf}
        estimateItemHeight={estimate}
        initialIndex={50000}
        initialAlignment="center"
        handle={handle}
        style={{ flex: 1 }}
        touchMomentum
        smoothScrollSteps
        renderItem={(n) => (
          <View id={'r' + n} label={'Row ' + n} onPress={() => {}} style={{ height: n % 2 ? 50 : 30 }} />
        )}
      />
    );
  }
  const initial = committed();
  ui.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  await initial;
  const frame = (time = now) => {
    now = time;
    ui.frame();
    return handle.scroll.getSnapshot().offset;
  };
  const row = (n: number) => host.semantics.find((s) => s.id === 'r' + n);
  const change = async (items: number[]) => {
    const done = committed();
    update(items);
    await done;
    frame();
  };
  return { ui, host, handle, frame, row, change };
}
it('settles real Yoga rows, jumps, resize, reorder, removal and teardown on manual frames', async () => {
  const { ui, host, handle, frame, row, change } = await fixture(95);
  frame();
  expect(row(50000)).toMatchObject({ y: 85, height: 30 });
  expect(host.semantics.filter((n) => n.role === 'listitem').length).toBeLessThan(30);
  expect(handle.scrollToKey(90001, 'end')).toBe(true);
  frame();
  expect(row(90001)?.y).toBe(150);
  expect(handle.scrollToKey(-1)).toBe(false);
  handle.scrollToIndex(45000, 'start');
  frame();
  handle.scroll.scrollBy(6);
  frame();
  expect(row(45000)?.y).toBe(-6);
  host.resize(220, 200);
  frame();
  expect(row(45000)?.y).toBe(-6);
  ui.setTextScale(1.5);
  frame();
  expect(row(45000)?.y).toBe(-6);
  await change(Array.from({ length: 100000 }, (_, i) => 99999 - i));
  expect(row(45000)?.y).toBe(-6);
  await change([]);
  expect(handle.scroll.getSnapshot().maxOffset).toBe(0);
  ui.destroy();
  expect(handle.scrollToIndex(1)).toBe(false);
  expect(handle.scroll.getSnapshot().connected).toBe(false);
});
it('keeps focused controls mounted outside the window', async () => {
  const { ui, handle, frame, row } = await fixture();
  frame();
  expect(ui.focus('r50000')).toBe(true);
  handle.scrollToIndex(2);
  frame();
  expect(row(50000)).toBeDefined();
  expect(ui.focus('r2')).toBe(true);
  frame();
  expect(row(50000)).toBeUndefined();
});

it('rebases the drag origin and keeps the coast alive across layout corrections', async () => {
  const { host, frame, row } = await fixture(85);
  frame();
  function event(type: string, time: number, y: number) {
    host.dispatch({ type, timeStamp: time, pointerType: 'touch', x: 20, y });
  }
  event('pointerdown', 0, 160);
  event('pointermove', 10, 120);
  frame(10);
  expect(row(50000)?.y).toBe(45);
  host.resize(300, 200);
  frame(15);
  event('pointermove', 20, 80);
  frame(20);
  expect(row(50000)?.y).toBe(5);
  event('pointermove', 30, 40);
  event('pointerup', 30, 40);
  frame(30);
  host.resize(260, 200);
  frame(40);
  expect(present(row(50000)).y).toBeLessThan(-35);
  const at40 = frame(40);
  expect(frame(60)).toBeGreaterThan(at40);
});
it('keeps an animated wheel destination through remeasurement', async () => {
  const { host, frame, row } = await fixture(85);
  frame();
  expect(host.dispatch({ type: 'wheel', x: 50, y: 100, deltaY: 1, deltaMode: 1 })).toBe(true);
  frame(20);
  const before = present(row(50000)).y;
  host.resize(250, 200);
  frame(20);
  expect(row(50000)?.y).toBeCloseTo(before);
  frame(90);
  expect(present(row(50000)).y).toBeLessThan(before);
});
it('does not consume initial alignment at zero height and fills a badly overestimated viewport', async () => {
  const { frame, host, handle, row } = await fixture(1000, 0);
  frame();
  expect(handle.scrollToIndex(2)).toBe(false);
  expect(row(50000)).toBeUndefined();
  host.resize(320, 1800);
  frame();
  expect(row(50000)?.y).toBe(885);
  expect(row(50020)).toBeDefined();
  expect(row(49980)).toBeDefined();
});

it('retains the pointer owner until release without transferring a press', async () => {
  const { host, handle, frame, row } = await fixture();
  frame();
  host.dispatch({ type: 'pointerdown', x: 20, y: 100, pointerType: 'mouse' });
  handle.scrollToIndex(100, 'start');
  frame();
  expect(row(50000)).toBeDefined();
  host.dispatch({ type: 'pointerup', x: 20, y: 100, pointerType: 'mouse' });
  frame();
  expect(row(50000)).toBeUndefined();
});

it('anchors at the live driver offset across insertion, not the last published snapshot', async () => {
  let live = 0;
  const writes: number[] = [];
  const driver = {
    setExtent(height: number, viewport: number) {
      live = Math.max(0, Math.min(live, height - viewport));
    },
    getOffset: () => live,
    setOffset(y: number) {
      live = y;
      writes.push(y);
    },
  };
  const { frame, handle, change, row } = await fixture(85, 200, {
    active: new Set(),
    info: { regions: 1, tiles: 0, rasterBytes: 0, copiedTiles: 0, copyCallMs: 0, drawCalls: 0, submittedQuads: 0 },
    prepare(_root, nodes) {
      const node = present(nodes.find((n) => n.props.role === 'list'));
      if (!node.scrollDriver) {
        live = node.scrollY;
        node.scrollDriver = driver;
      }
      node.scrollRenderRange = { start: live - 200, end: live + 400 };
      return false;
    },
    capture() {},
    afterPaint() {},
    setEnabled() {},
    destroy() {},
  });
  frame();
  expect(handle.scroll.getSnapshot().mode).toBe('native');
  live += 92; // The centered row now starts seven pixels above the viewport.
  const items = Array.from({ length: 100000 }, (_, i) => i);
  await change([-1, ...items]);
  expect(row(50000)?.y).toBe(-7);
  expect(live).toBe(handle.scroll.getSnapshot().offset);
  await change(items);
  expect(row(50000)?.y).toBe(-7);
  writes.length = 0;
  frame();
  expect(writes).toEqual([]);
});
