import { createRef, useState } from 'react';
import { expect, test } from 'vitest';
import { DrawOp, Image, Text, View, useTimeline, animate, type NodeHandle, type TimelineHandle } from '../src/core.ts';
import { sample } from '../src/motion/sample.ts';
import { commands, createMotionHarness, recordTransitions } from './support/motion-harness.ts';
import { expectClose, expectInterrupted, expectSettled } from './support/motion-samples.ts';
import { exactly, last, nth } from './support/narrow.ts';

test('recorded content channels agree with the evaluator on one clock', async ({ onTestFinished }) => {
  const ui = createMotionHarness({
    motion: { duration: 400, curve: [0, 0, 1, 1], reducedMotion: false },
    images: {
      bytes: 8,
      get: (id) => ({ handle: id, width: 1, height: 1, bytes: 4 }),
      tick() {},
      invalidate() {},
      dispose() {},
      async preload() {},
    },
  });
  onTestFinished(ui.destroy);
  function scene(to: boolean) {
    const color = to ? '#0000ff' : '#ff0000';
    const amount = to ? 0.8 : 0.2;
    const size = { width: 100, height: 20 };
    return (
      <View>
        <View
          transition="platform"
          fill={amount}
          style={{ ...size, background: color, borderColor: color, borderRadius: to ? 10 : 2 }}
        />
        <Text transition="platform" style={{ ...size, color }}>
          A
        </Text>
        <Image transition="platform" src="a" src2="b" mix={amount} style={{ ...size, tint: color }} />
      </View>
    );
  }
  const times = [100, 116, 200, 300, 499, 501];
  const [, ...frames] = await recordTransitions(ui, [
    { time: 0, render: scene(false) },
    { time: 100, render: scene(true) },
    ...times.slice(1).map((time) => ({ time })),
  ]);
  const samples = frames.map((frame, i) => {
    const fraction = sample<number>({ type: 'timing', duration: 400, curve: 'linear' }, 0, 1, nth(times, i) - 100);
    const p = fraction.value;
    const rgba = [1 - p, 0, p, 1];
    const amount = 0.2 + 0.6 * p;
    const [background, fill] = exactly(commands(frame, DrawOp.Rect), 2);
    expectClose(nth(background, 9), 2 + 8 * p);
    expectClose(nth(fill, 3), 100 * amount);
    const [first, second] = exactly(commands(frame, DrawOp.Image), 2);
    for (const item of [background, nth(commands(frame, DrawOp.Ring), 0), nth(commands(frame, DrawOp.Glyph), 0), first])
      expectClose([...item.slice(5, 9)], rgba);
    expectClose(
      [...second.slice(5, 9)],
      rgba.map((value) => value * amount),
    );
    return fraction;
  });
  expectSettled(last(samples), 1);
});

test('spring interruptions keep velocity without an intervening paint', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const spring = { type: 'spring', response: 400, dampingFraction: 0.6 } as const;
  const card = (x: number) => (
    <View
      transition={{ translateX: spring }}
      style={{ width: 50, height: 30, left: 120, background: '#ff0000', translateX: x }}
    />
  );
  const frames = await recordTransitions(ui, [
    { time: 0, render: card(0) },
    { time: 10, render: card(100) },
    { time: 90, render: card(-30) },
    { time: 106 },
    { time: 160 },
    { time: 4000 },
  ]);
  const interrupted = sample<number>(spring, 0, 100, 80);
  expect(interrupted.velocity).toBeGreaterThan(0);
  const position = (i: number) => nth(nth(commands(nth(frames, i), DrawOp.Rect), 0), 1) - 120;
  expectClose(position(2), interrupted.value);
  const values = [0, 16, 70, 3910].map((elapsed) =>
    sample<number>(spring, interrupted.value, -30, elapsed, interrupted.velocity),
  );
  expectInterrupted(nth(values, 0), interrupted.velocity);
  for (const [i, value] of values.entries()) expectClose(position(i + 2), value.value);
  expectSettled(last(values), -30);
});

test('transition runs stop at the first invalid step and distinguish unmounting from sampling', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const [first, same, empty] = exactly(
    await recordTransitions(ui, [
      { time: 3, render: <View style={{ background: '#ff0000' }} /> },
      { time: 3 },
      { time: 3, render: null },
    ]),
    3,
  );
  expect(first.commands.length).toBeGreaterThan(0);
  expect(same.commands).toEqual(first.commands);
  expect(empty.commands).toHaveLength(0);
  await expect(recordTransitions(ui, [{ time: 2 }, { time: 7 }])).rejects.toThrow(/cannot go back/);
  expect(ui.clock.now()).toBe(3);
});

test('timeline controls share the sample clock and completion effects settle before capture', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const panel = createRef<NodeHandle>();
  let handle!: TimelineHandle;
  function Panel() {
    const [done, setDone] = useState(false);
    handle = useTimeline(
      () => animate(panel, { translateX: [0, 80] }, { type: 'timing', duration: 100, curve: 'linear' }),
      [],
      { onFinished: () => setDone(true) },
    );
    return <View ref={panel} style={{ width: 30, height: 20, background: done ? '#00ff00' : '#ff0000' }} />;
  }
  const steps = [
    { time: 1, render: <Panel /> },
    { time: 10, action: () => handle.play() },
    { time: 60 },
    {
      time: 60,
      action: () => {
        handle.seek(75);
        handle.reverse();
      },
    },
    { time: 135 },
  ];
  const frames = await recordTransitions(ui, steps);
  const cards = frames.map((frame) => nth(commands(frame, DrawOp.Rect), 0));
  expect(cards.map((card) => card[1])).toEqual([0, 0, 40, 60, 0]);
  expectClose([...nth(cards, 4).slice(5, 9)], [0, 1, 0, 1]);
  expect(await handle.finished).toBe(true);
});
