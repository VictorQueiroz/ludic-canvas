import { readFile } from 'node:fs/promises';
import { useEffect, useState } from 'react';
import { expect, it, onTestFinished } from 'vitest';
import {
  createHeadlessHost,
  createPortableUI,
  createScrollHandle,
  FontBook,
  RecordingRenderer,
  ScrollArea,
  View,
  type ViewProps,
} from '../src/core.ts';
import type { LayerAnimation } from '../src/platform/contracts.ts';
import { sample } from '../src/motion/sample.ts';
import { present } from '../src/present.ts';
import { HostedScrolls } from '../src/runtime/motion/hosted-scrolls.ts';
import type { HostNode } from '../src/runtime/nodes.ts';
import { YogaLayout } from '../src/wasm/layout.ts';

/** A root whose renderer plays scrolls, and what that renderer was told. */
async function fixture(props: ViewProps = {}, exit?: ViewProps['exit']) {
  let now = 0;
  const host = createHeadlessHost({ width: 300, height: 300 }, { clock: { now: () => now } });
  host.presentedTransforms = () => undefined;
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const renderer = new RecordingRenderer({ version: 2, timelines: true });
  const played: (LayerAnimation & { at: number })[] = [];
  const { animate } = renderer;
  Object.assign(renderer, {
    patch: undefined,
    animate(change: LayerAnimation) {
      played.push({ ...change, at: now });
      animate?.(change);
    },
  });
  const ui = createPortableUI({ host, layout, renderer, fonts: new FontBook(), retainFrame: true });
  onTestFinished(() => ui.destroy());
  const scroll = createScrollHandle();
  const regions: HostNode[] = [];
  let drop: () => void = () => undefined;
  let turn: () => void = () => undefined;
  const across = props.scrollAxis === 'horizontal';
  await new Promise<void>((resolve) => {
    function App() {
      const [rows, setRows] = useState(Array.from({ length: 60 }, (_, i) => i));
      const [axis, setAxis] = useState(props.scrollAxis);
      useEffect(() => {
        turn = () => setAxis('horizontal');
        drop = () => setRows((rows) => rows.filter((i) => i !== 2));
        resolve();
      }, []);
      return (
        <ScrollArea
          label="Region"
          touchMomentum
          smoothScrollSteps
          {...props}
          scrollAxis={axis}
          ref={(node: HostNode | null) => {
            if (node) regions.push(node);
          }}
          scrollHandle={scroll}
          style={{ height: 100, width: 200 }}
        >
          {rows.map((i) => (
            <View
              key={i}
              exit={exit}
              style={{ height: 20, width: across ? 20 : 200, flexShrink: 0, background: '#123456' }}
            />
          ))}
        </ScrollArea>
      );
    }
    ui.render(<App />);
  });
  const node = present(regions[0], 'region');
  node.ctx.hostedScrolls = new HostedScrolls();
  const frame = (at: number) => {
    now = at;
    ui.frame();
    return node.scrollY + node.overscrollY;
  };
  frame(0);
  const send = (type: string, time: number, other: Record<string, unknown>) => {
    now = time;
    host.dispatch({ type, timeStamp: time, pointerType: 'touch', x: 90, y: 90, ...other });
  };
  return {
    node,
    played,
    frame,
    drop: () => drop(),
    turn: () => turn(),
    wheel: (time: number, other: Record<string, unknown>) => send('wheel', time, { y: 40, ...other }),
    touch: (time: number) => send('pointerdown', time, {}),
    scrollBy(time: number, delta: number) {
      now = time;
      scroll.scrollBy(delta);
    },
    /** A drag of 50 pixels that leaves at a speed in pixels per millisecond. */
    fling(speed = 1) {
      const place = (by: number) => (across ? { x: 90 - by, y: 50 } : { y: 90 - by });
      send('pointerdown', 0, place(0));
      for (let i = 1; i <= 5; i++) send('pointermove', (10 * i) / speed, place(10 * i));
      send('pointerup', 50 / speed, place(50));
      return 50 / speed;
    },
    /** Where the renderer has the content by itself, from the last motion that it was told. */
    shown(at: number) {
      const {
        spec,
        target,
        at: start,
      } = present(played.findLast(({ layer }) => layer === node.scrollLayer?.id) ?? played.at(-2), 'motion');
      return -sample(present(spec, 'spec'), target, target, at - start).value;
    },
  };
}

it.each<[string, ViewProps, number]>([
  ['a coast', {}, 1],
  ['a fast coast into the end', {}, 8],
  ['a coast across', { scrollAxis: 'horizontal' }, 1],
])('describes %s once, as the page then follows it', async (_, props, speed) => {
  const { fling, frame, played, shown, node } = await fixture(props);
  const start = fling(speed);
  frame(start);
  expect(played).toHaveLength(2);
  expect(played[0]?.property).toBe(props.scrollAxis ? 'translateX' : 'translateY');
  const end = present(played[0], 'motion').target;
  for (let t = start + 8; t < start + 3000 && node.ctx.touchGlide; t += 16) {
    const at = frame(t);
    if (node.ctx.touchGlide) expect(Math.abs(shown(t) - at)).toBeLessThan(0.1);
  }
  expect(played).toHaveLength(2);
  expect(node.ctx.touchGlide).toBeUndefined();
  expect(-end).toBeCloseTo(node.scrollY, 1);
  // At rest there is no layer, so the picture is the one that the page would paint by itself.
  frame(start + 4000);
  expect(node.scrollLayer).toBeUndefined();
  expect(node.scrollRenderRange).toBeUndefined();
});

it('describes a step, and its new destination from where it is', async () => {
  const { wheel, frame, played, shown, node } = await fixture();
  wheel(0, { deltaY: 1, deltaMode: 2 });
  frame(0);
  for (const t of [16, 32, 48]) expect(Math.abs(shown(t) - frame(t))).toBeLessThan(0.1);
  expect(played).toHaveLength(2);
  wheel(60, { deltaY: 1, deltaMode: 2 });
  const before = shown(60);
  frame(60);
  expect(played).toHaveLength(4);
  expect(Math.abs(shown(60) - before)).toBeLessThan(0.1);
  for (let t = 76; t < 300; t += 16) expect(Math.abs(shown(t) - frame(t))).toBeLessThan(0.1);
  frame(1000);
  expect(node.scrollY).toBe(200);
});

it('describes a spring back from an end', async () => {
  const { wheel, frame, shown, node } = await fixture();
  for (let t = 0; t < 160; t += 16) {
    wheel(t, { deltaY: -20, deltaMode: 0, elastic: true });
    frame(t);
  }
  let followed = 0;
  for (let t = 160; t < 1000; t += 16) {
    const at = frame(t);
    if (!node.scrollLayer) continue;
    followed++;
    expect(at).toBeLessThan(0);
    // Under half a pixel the page ends the spring at once. The renderer takes one more sample.
    expect(Math.abs(shown(t) - at)).toBeLessThan(at < -0.6 ? 0.01 : 0.5);
  }
  expect(followed).toBeGreaterThan(5);
  expect(node.overscrollY).toBe(0);
});

it('takes input from where the renderer shows the content, not from the last frame', async () => {
  const { fling, frame, touch, shown, node } = await fixture();
  const start = fling();
  const last = frame(start);
  // The page was busy for 300 ms.
  const expected = shown(start + 300);
  touch(start + 300);
  expect(expected).toBeGreaterThan(last + 100);
  expect(node.scrollY).toBeCloseTo(expected, 1);
  expect(frame(start + 316)).toBeCloseTo(expected, 1);
});

it('scrolls by a distance from where the renderer shows the content', async () => {
  const { wheel, frame, scrollBy, shown, node } = await fixture();
  wheel(0, { deltaY: 1, deltaMode: 2 });
  const last = frame(0);
  // The page was busy for 100 ms.
  const expected = shown(100);
  expect(expected).toBeGreaterThan(last + 50);
  scrollBy(100, 10);
  // A second command adds to the first.
  scrollBy(100, 5);
  frame(100);
  expect(node.scrollY).toBeCloseTo(expected + 15, 1);
  expect(frame(300)).toBeCloseTo(expected + 15, 1);
});

it('moves a region in one direction when it turns and scrolls before the next frame', async () => {
  const { wheel, frame, played, turn, node } = await fixture();
  wheel(0, { deltaY: 1, deltaMode: 2 });
  frame(0);
  const layers = played.map(({ layer }) => layer);
  expect(played.map(({ property }) => property)).toEqual(['translateY', 'translateY']);
  turn();
  await expect.poll(() => node.props.scrollAxis).toBe('horizontal');
  wheel(50, { deltaX: 1, deltaMode: 2 });
  // A turned region starts again, whatever the renderer still shows.
  expect(node.scrollSeek?.target).toBe(200);
  frame(50);
  const across = played.slice(2);
  expect(across.map(({ property }) => property)).toEqual(['translateX', 'translateX']);
  // A layer that stays would keep its old motion as well.
  for (const { layer } of across) expect(layers).not.toContain(layer);
});

it('scrolls a region on the page while the application chooses its rows', async () => {
  // Only the application knows which rows belong to a later offset.
  const { fling, frame, played, node } = await fixture({ scrollContent: { height: 2400, origin: 0 } });
  const start = fling();
  const before = frame(start);
  expect(frame(start + 100)).toBeGreaterThan(before + 20);
  expect(played).toEqual([]);
  expect(node.scrollRenderRange).toBeUndefined();
});

it('copies the rows of a moving region, and places them where they show', async () => {
  const { fling, frame, node } = await fixture();
  const start = fling();
  frame(start);
  const row = present(node.children[5], 'row');
  if (!('abs' in row)) throw new Error('No row');
  for (const t of [16, 32, 200]) {
    const at = frame(start + t);
    expect(row.abs.y).toBeCloseTo(100 - at, 3);
    expect(row.shownOrigin?.space).toBe(node.scrollLayer);
  }
});

it('paints a region itself while a row leaves, without moving that row', async () => {
  const { fling, frame, drop, node } = await fixture({}, { opacity: 0 });
  const start = fling();
  frame(start);
  const row = present(node.children[2], 'row');
  if (!('abs' in row)) throw new Error('No row');
  const then = frame(start + 16);
  const before = row.abs.y + then;
  drop();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const at = frame(start + 32);
  expect(node.ctx.exits?.size).toBe(1);
  expect(node.scrollLayer).toBeUndefined();
  expect(row.abs.y + at).toBeCloseTo(before, 1);
});
