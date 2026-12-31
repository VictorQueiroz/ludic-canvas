import { nativeCommands } from '../src/platform/native-commands.ts';
import { useState } from 'react';
import { drawProgressRing } from '../src/runtime/progress.ts';
import { expect, it } from 'vitest';
import { withAnimation, View, DrawOp, defaultPlatformMotion, type DrawFrame } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';

// Bars fill the whole box; portable arcs are disjoint one-pixel-high spans.
const rect = (frame: DrawFrame) =>
  present(
    commands(frame, DrawOp.Rect).find((row) => nth(row, 4) > 1),
    'commands match',
  );
function coverage(frame: DrawFrame, x: number, y: number) {
  return commands(frame, DrawOp.Rect)
    .filter((r) => r[4] === 1 && nth(r, 1) <= x && x < nth(r, 1) + nth(r, 3) && r[2] === y)
    .map((r) => r[8]);
}
function quadrants(frame: DrawFrame) {
  return (
    [
      [62, 7],
      [62, 32],
      [37, 32],
      [37, 7],
    ] as const
  ).map(([x, y]) => coverage(frame, x, y)[0] ?? 0);
}
const bar = <View style={{ width: 100, height: 8 }} progressBar={{ color: '#ff0000' }} />;

it('sweeps a two-percent bit, stretches it at midpoint and wraps on the root clock', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true, scale: 1.25 });
  onTestFinished(ui.destroy);
  const first = await ui.render(bar);
  expect([...rect(first).slice(1, 5)]).toEqual([0, 0, 2.5, 10]);
  expect([...rect(ui.at(2000)).slice(1, 5)]).toEqual([60, 0, 7.5, 10]);
  const near = rect(ui.at(3999));
  expect(nth(near, 1) + nth(near, 3)).toBeLessThanOrEqual(125);
  expect(ui.at(4000).commands).toEqual(first.commands);
});

it('pulses the whole premultiplied track without horizontal movement under reduced motion', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true, reducedMotion: true });
  onTestFinished(ui.destroy);
  await ui.render(bar);
  for (const [time, alpha] of [
    [0, 0.25],
    [500, 0.5],
    [1000, 0.75],
    [2000, 0.25],
  ] as const) {
    const cmd = rect(ui.at(time));
    expect([...cmd.slice(1, 9)]).toEqual([0, 0, 100, 8, alpha, 0, 0, alpha]);
  }
});

it('turns a three-quarter arc in place under reduced motion and respects slower clocks', async ({ onTestFinished }) => {
  const ui = createMotionHarness({
    reducedMotion: true,
    retainFrame: true,
    motion: { ...defaultPlatformMotion, animationScale: 2 },
  });
  onTestFinished(ui.destroy);
  const start = await ui.render(
    <View progressRing={{ width: 4, trackColor: 'transparent' }} style={{ width: 80, height: 40 }} />,
  );
  expect(coverage(start, 40, 2)).toEqual([1]);
  expect(coverage(start, 27, 7)).toEqual([]);
  expect(coverage(start, 52, 7)).toEqual([1]);
  const shifted = ui.at(450);
  expect(coverage(shifted, 58, 20)).toEqual([1]);
  expect(coverage(shifted, 27, 7)).toEqual([1]);
  expect(coverage(shifted, 52, 7)).toEqual([]);
  expect(ui.at(1800).commands).toEqual(start.commands);
});

it('stops both loops at zero scale and lets a retaining host stay idle', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true, motion: { ...defaultPlatformMotion, animationScale: 0 } });
  onTestFinished(ui.destroy);
  const first = await ui.render(<View progressRing={{}} progressBar={{}} style={{ width: 100, height: 40 }} />);
  expect(commands(first, DrawOp.Ring)).toHaveLength(1);
  expect(quadrants(first)).toEqual([1, 1, 1, 0]);
  expect(rect(first)).toBeDefined();
  expect(ui.advance(500)).toBe(first);
});

it('retargets bar and ring independently with one progress spec, then idles', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const scene = (a: number, b: number) => (
    <View
      progressBar={{ value: a }}
      progressRing={{ value: b, trackColor: 'transparent' }}
      transition={{ progress: { duration: 100, curve: 'linear' } }}
      style={{ width: 100, height: 40 }}
    />
  );
  await ui.render(scene(-1, 2));
  await ui.render(scene(1, 0));
  const mid = ui.advance(25);
  expect(rect(mid)[3]).toBe(25);
  expect(quadrants(mid)).toEqual([1, 1, 1, 0]);
  await ui.render(scene(0.75, 0.25));
  const half = ui.advance(50);
  expect(rect(half)[3]).toBe(50);
  expect(quadrants(half)).toEqual([1, 1, 0, 0]);
  const end = ui.advance(50);
  expect(rect(end)[3]).toBe(75);
  expect(quadrants(end)).toEqual([1, 0, 0, 0]);
  expect(ui.advance(1)).toBe(end);
});

it('forgets the old numeric target across indeterminate and absent indicators', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const value = (value: number) => <View progressBar={{ value }} style={{ width: 100, height: 8 }} />;
  await ui.render(value(0.25));
  await ui.render(bar);
  expect(rect(await ui.render(value(0.5)))[3]).toBe(50);
  await ui.render(<View />);
  expect(rect(await ui.render(value(0.75)))[3]).toBe(75);
  await ui.render(value(1));
  expect(rect(ui.advance(200))[3]).toBe(100);
});

it('samples determinate channels behind a clip without restarting them on reveal', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const scene = (left: number, value: number) => (
    <View style={{ width: 100, height: 100, overflow: 'hidden' }}>
      <View
        style={{ left, width: 100, height: 20 }}
        progressBar={{ value }}
        transition={{ progress: { duration: 100, curve: 'linear' } }}
      />
    </View>
  );
  await ui.render(scene(0, 0));
  expect(commands(await ui.render(scene(200, 1)), DrawOp.Rect)).toHaveLength(0);
  ui.advance(50);
  expect(rect(await ui.render(scene(0, 1)))[3]).toBe(50);
  expect(rect(ui.advance(50))[3]).toBe(100);
});

it('keeps track opacity premultiplied and limits the stroke after scaling', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ scale: 2 });
  onTestFinished(ui.destroy);
  const frame = await ui.render(
    <View
      progressRing={{ value: 0, color: '#ff0000', width: 1000 }}
      style={{ width: 80, height: 40, opacity: 0.5, scale: 0.5 }}
    />,
  );
  const track = commands(frame, DrawOp.Ring);
  expect(track).toHaveLength(1);
  expect([...nth(track, 0).slice(5, 11)]).toEqual([0.125, 0, 0, 0.125, 20, 20]);
});

it('commits each indicator independently before paint and honors a live zero scale', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  let moveBar!: (x: number) => void, moveRing!: (x: number) => void;
  function Status() {
    const [barValue, setBar] = useState(0);
    const [ringValue, setRing] = useState(0);
    moveBar = setBar;
    moveRing = setRing;
    return (
      <View
        style={{ width: 100, height: 40 }}
        progressBar={{ value: barValue }}
        progressRing={{ value: ringValue, trackColor: 'transparent' }}
      />
    );
  }
  await ui.render(<Status />);
  withAnimation({ progress: { duration: 100, curve: 'linear' } }, () => moveBar(1));
  withAnimation({ progress: { duration: 200, curve: 'linear' } }, () => moveRing(1));
  ui.at(1);
  const mid = ui.at(51);
  expect(rect(mid)[3]).toBe(50);
  expect(quadrants(mid)).toEqual([1, 0, 0, 0]);
  ui.root.setMotion({ ...defaultPlatformMotion, animationScale: 0 });
  const end = ui.at(52);
  expect(rect(end)[3]).toBe(100);
  expect(commands(end, DrawOp.Ring)).toHaveLength(1);
  expect(ui.at(53)).toBe(end);
});

it('emits disjoint portable spans at partial opacity, including both round caps', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const frame = await ui.render(
    <View style={{ width: 32, height: 32, opacity: 0.5 }} progressRing={{ value: 0.25, color: '#ff0000', width: 4 }} />,
  );
  const track = commands(frame, DrawOp.Ring);
  expect(track.map((row) => row[8])).toEqual([0.125]);
  const seen = new Set<number>();
  for (const span of commands(frame, DrawOp.Rect)) {
    expect(span[8]).toBeLessThanOrEqual(0.5);
    expect(span[5]).toBe(span[8]);
    for (let x = nth(span, 1); x < nth(span, 1) + nth(span, 3); x++) {
      const key = nth(span, 2) * 32 + x;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  }
  expect(coverage(frame, 15, 2)).toEqual([0.5]);
  expect(coverage(frame, 25, 6)).toEqual([0.5]);
  expect(coverage(frame, 30, 16)).toEqual([0.5]);
  expect(coverage(frame, 16, 30)).toEqual([]);
});
it('bounds portable work and rejects non-finite device geometry', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const batch = ui.renderer;
  for (const size of [Infinity, Number.MAX_VALUE, 1e20]) {
    batch.begin(32, 32, 0);
    drawProgressRing(batch, { x: 0, y: 0, w: size, h: size }, [1, 0, 0, 1], undefined, 4, 0.75, 0);
    batch.end();
    if (size === 1e20) {
      expect(batch.submittedQuads).toBeGreaterThan(1);
      expect(batch.submittedQuads).toBeLessThan(4096);
      expect(batch.frame.commands.every(Number.isFinite)).toBe(true);
    } else expect(batch.submittedQuads).toBe(0);
  }
});

it('negotiates a single round-capped stroke without touching shape or patch tags', () => {
  for (const drawVersion of [1, 2])
    for (const arcVersion of [undefined, 0, 1, 2]) {
      let data!: Float32Array;
      const writer = nativeCommands(
        {
          drawVersion,
          arcVersion,
          submit(_surface, commands) {
            data = commands;
          },
        },
        1,
      );
      const supported = drawVersion === 2 && arcVersion === 1;
      expect(!!writer.arc).toBe(supported);
      writer.begin(32, 32, 0);
      drawProgressRing(writer, { x: 0, y: 0, w: 32, h: 32 }, [0.5, 0, 0, 0.5], [0, 0, 0, 0], 4, 0.25, 0);
      writer.end();
      if (supported) {
        expect(data.length).toBe(24);
        expect([...data.slice(0, 14)]).toEqual([DrawOp.Ring, 0, 0, 32, 32, 0.5, 0, 0, 0.5, 16, 4, 0, -90, 90]);
        expect(data.slice(14).every((v) => v === 0)).toBe(true);
      } else expect(data[0]).toBe(DrawOp.Rect);
      writer.dispose();
    }
});
