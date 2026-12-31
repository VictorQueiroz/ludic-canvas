import { expect, test } from 'vitest';
import { DrawOp, View } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { expectClose, expectInterrupted, expectSettled } from './support/motion-samples.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';

test('a retarget preserves the position and premultiplied color on the interruption frame', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ start: 500 });
  onTestFinished(ui.destroy);
  const card = (translateX: number, background: string) => (
    <View transition={200} style={{ width: 80, height: 50, translateX, background, opacity: 0.5 }} />
  );
  await ui.render(card(0, '#ff0000'));
  await ui.render(card(100, '#0000ff'));
  const before = nth(commands(ui.at(600), DrawOp.Rect), 0);
  expectClose(nth(before, 1), 87.5);
  expectClose([...before.slice(5, 9)], [0.0625, 0, 0.4375, 0.5]);
  const after = nth(commands(await ui.render(card(-20, '#00ff00')), DrawOp.Rect), 0);
  expectClose([...after.slice(1, 9)], [...before.slice(1, 9)]);
  const final = nth(commands(ui.at(800), DrawOp.Rect), 0);
  expectClose(nth(final, 1), -20);
  expectClose([...final.slice(5, 9)], [0, 0.5, 0, 0.5]);
});

test('manual host time determines release velocity in points per second, including a stop', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const releases: number[][] = [];
  await ui.render(
    <View
      onPointerUp={({ velocityX, velocityY }) =>
        releases.push([present(velocityX, 'velocityX'), present(velocityY, 'velocityY')])
      }
    />,
  );
  for (const pause of [0, 40]) {
    ui.host.dispatch({ type: 'pointerdown', x: 10, y: 100 });
    ui.advance(10);
    ui.host.dispatch({ type: 'pointermove', x: 15, y: 90 });
    ui.advance(10 + pause);
    ui.host.dispatch({ type: 'pointerup', x: 20, y: 80 });
  }
  expect(releases).toHaveLength(2);
  expectClose(nth(releases, 0), { x: 500, y: -1000 });
  expectClose(nth(releases, 1), { x: 0, y: 0 });
});

test('settlement requires the target and zero velocity, not just a stationary sample', () => {
  const moving = { value: 60, velocity: -125, settled: false };
  expectInterrupted(moving, -125);
  expect(() => expectInterrupted(moving, 125)).toThrow(/velocity.*-125.*125/);
  expect(() => expectSettled({ ...moving, velocity: 0 })).toThrow(/still running/);
  expect(() => expectSettled({ ...moving, settled: true })).toThrow(/velocity/);
  const stopped = { value: { x: 1, y: 2 }, velocity: { x: 0, y: 0 }, settled: true };
  expectSettled(stopped);
  expectSettled(stopped, { x: 1.0001, y: 2 });
  expect(() => expectSettled(stopped, { x: 1, y: 3 })).toThrow(/value\[1\].*2.*3/);
  expect(() => expectInterrupted(stopped, [0, 0])).toThrow(/already settled/);
});

test('compares each channel with bounded tolerance and reports malformed samples', () => {
  const velocity = { translateX: 10, translateY: -5, scaleX: 1, scaleY: 2, rotation: 0.125 };
  expectInterrupted({ value: velocity, velocity, settled: false }, [10, -5, 1, 2, 0.125], 0);
  expect(() => expectClose([0, 0, 0, 1], [0, 0, 0, 0.5])).toThrow(/value\[3\] is 1/);
  expect(() => expectClose([1, 2], [1])).toThrow(/components/);
  expect(() => expectClose(0, 1, Infinity)).toThrow(/tolerance/);
  expect(() => expectClose(NaN, NaN)).toThrow(/NaN/);
  expect(() => expectSettled({ value: [1, 2], velocity: 0, settled: true })).toThrow(/components/);
});
