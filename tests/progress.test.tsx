import { useState } from 'react';
import { expect, it } from 'vitest';
import { withAnimation, View, DrawOp, defaultPlatformMotion, type DrawFrame } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';

const rect = (frame: DrawFrame) => commands(frame, DrawOp.Rect)[0]!;
const lines = (frame: DrawFrame) => commands(frame, DrawOp.Line);
const bar = <View style={{ width: 100, height: 8 }} progressBar={{ color: '#ff0000' }} />;

it('sweeps a two-percent bit, stretches it at midpoint and wraps on the root clock', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true, scale: 1.25 });
  onTestFinished(ui.destroy);
  const first = await ui.render(bar);
  expect([...rect(first).slice(1, 5)]).toEqual([0, 0, 2.5, 10]);
  expect([...rect(ui.at(2000)).slice(1, 5)]).toEqual([60, 0, 7.5, 10]);
  const near = rect(ui.at(3999));
  expect(near[1]! + near[3]!).toBeLessThanOrEqual(125);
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
  expect(lines(start)).toHaveLength(30);
  expect([...lines(start)[0]!.slice(1, 3)]).toEqual([40, 2]);
  expect([...lines(ui.at(450))[0]!.slice(1, 3)]).toEqual([58, 20]);
  expect(ui.at(1800).commands).toEqual(start.commands);
});

it('stops both loops at zero scale and lets a retaining host stay idle', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true, motion: { ...defaultPlatformMotion, animationScale: 0 } });
  onTestFinished(ui.destroy);
  const first = await ui.render(<View progressRing={{}} progressBar={{}} style={{ width: 100, height: 40 }} />);
  expect(lines(first)).toHaveLength(70);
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
  expect(lines(mid)).toHaveLength(30);
  await ui.render(scene(0.75, 0.25));
  const half = ui.advance(50);
  expect(rect(half)[3]).toBe(50);
  expect(lines(half)).toHaveLength(20);
  const end = ui.advance(50);
  expect(rect(end)[3]).toBe(75);
  expect(lines(end)).toHaveLength(10);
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
  const track = lines(frame);
  expect(track).toHaveLength(40);
  expect([...track[0]!.slice(5, 10)]).toEqual([0.125, 0, 0, 0.125, 20]);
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
  expect(lines(mid)).toHaveLength(10);
  ui.root.setMotion({ ...defaultPlatformMotion, animationScale: 0 });
  const end = ui.at(52);
  expect(rect(end)[3]).toBe(100);
  expect(lines(end)).toHaveLength(40);
  expect(ui.at(53)).toBe(end);
});
