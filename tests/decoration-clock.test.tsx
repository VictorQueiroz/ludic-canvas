import { expect, it } from 'vitest';
import { View, Line, DrawOp, defaultPlatformMotion, type DrawFrame } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { nth } from './support/narrow.ts';

const motion = (animationScale: number) => ({ ...defaultPlatformMotion, animationScale });
const glow = (frame: DrawFrame) => nth(commands(frame, DrawOp.Glow), 0);
const dash = (frame: DrawFrame) => nth(commands(frame, DrawOp.Line), 0);
const opacity = (frame: DrawFrame) => nth(nth(commands(frame, DrawOp.Rect), 0), 8);
const card = (
  <View style={{ width: 80, height: 40, background: '#fff', breathe: 0.5, glow: { color: '#ff0000', pulse: 0.7 } }} />
);

it('anchors breathing and pulse to the same loop time without moving the submission clock', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const start = await ui.render(card);
  const id = nth(glow(start), 11);
  for (const [time, scale] of [
    [1234, 1],
    [2468, 2],
    [2600, 0.5],
    [17890, 1.25],
  ] as const) {
    ui.root.setMotion(motion(scale));
    const frame = ui.at(time);
    expect(frame.time).toBe(time / 1000);
    const seconds = time / 1000 / scale;
    expect(opacity(frame)).toBeCloseTo(1 - 0.5 * (0.5 + 0.5 * Math.sin(1.3 * seconds + id)), 5);
    expect(Math.sin(2.2 * frame.time + nth(glow(frame), 11))).toBeCloseTo(Math.sin(2.2 * seconds + id), 5);
  }
});

it.each([-15, 15])('keeps the signed dash phase at %s and stops without freezing mutable geometry', async (speed) => {
  const ui = createMotionHarness({ retainFrame: true, scale: 2, motion: motion(2) });
  const to: [number, number] = [40, 10];
  try {
    await ui.render(<Line from={[0, 10]} to={to} speed={speed} width={2} dash={12} />);
    const at = ui.at(1243);
    expect(dash(at)[10]).toBe(24);
    expect(dash(at)[11]).toBe(speed);
    ui.root.setReducedMotion(true);
    const stopped = ui.at(1500);
    expect(dash(stopped)[11]).toBe(0);
    expect(ui.at(1600)).toBe(stopped);
    to[0] = 55;
    expect(dash(ui.at(1800))[3]).toBe(110);
    ui.root.setReducedMotion(false);
    expect(dash(ui.at(2100))[11]).toBe(speed);
  } finally {
    ui.destroy();
  }
});

it('allows retained surfaces to rest under reduction and scale zero, then resumes in phase', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const id = nth(glow(await ui.render(card)), 11);
  ui.root.setReducedMotion(true);
  const reduced = ui.at(123);
  expect(opacity(reduced)).toBe(1);
  expect(glow(reduced)[10]).toBe(0);
  expect(ui.at(130)).toBe(reduced);
  ui.root.setReducedMotion(false);
  ui.root.setMotion(motion(0));
  const still = ui.at(200);
  expect(ui.at(250)).toBe(still);
  ui.root.setMotion(motion(2));
  const active = ui.at(2000);
  expect(opacity(active)).toBeCloseTo(1 - 0.5 * (0.5 + 0.5 * Math.sin(1.3 + id)), 5);
  expect(glow(active)[10]).toBeCloseTo(0.7);
  expect(ui.at(2040)).not.toBe(active);
});

it('encodes a linear glow separately from pulse, phase and numeric falloff', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const linear = glow(
    await ui.render(
      <View style={{ width: 80, height: 40, glow: { color: '#ffffff', profile: 'linear', spread: 0, pulse: 0.5 } }} />,
    ),
  );
  expect([...linear.slice(3, 5)]).toEqual([40, 20]);
  expect(linear[10]).toBe(0.5);
  expect(linear[12]).toBe(1);
  expect(glow(await ui.render(card))[12]).toBe(0);
});
