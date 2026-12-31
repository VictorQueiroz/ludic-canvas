import { it, expect } from 'vitest';
import {
  AnimatedValue,
  AnimatedValueSystem,
  AnimationInterrupted,
  timing,
  spring,
  type AnimatedValueCommand,
} from '../src/motion/index.ts';

it('retargets at the command time, transfers velocity and settles exactly once', async () => {
  let now = 0;
  const system = new AnimatedValueSystem(() => now);
  const offset = new AnimatedValue(system, 0);
  const mapped = offset.linear(2, 1).clamp(0, 200);
  const first = offset.animateTo(100, timing(100, 'linear'));
  system.tick((now = 25));
  expect(mapped.value).toBeCloseTo(51);
  expect(mapped.velocity).toBeCloseTo(2000);
  now = 50;
  const second = offset.animateTo(0, spring());
  await expect(first).rejects.toMatchObject({ value: 50, velocity: 1000 });
  expect(offset.value).toBeCloseTo(50);
  expect(offset.velocity).toBeCloseTo(1000);
  system.tick((now = 5000));
  await expect(second).resolves.toEqual({ value: 0, velocity: 0 });
  expect(system.animating).toBe(false);
});

it('supports snapping, reduced motion, stopping and disposal', async () => {
  const system = new AnimatedValueSystem(() => 0);
  const value = new AnimatedValue(system, 5);
  const pending = value.animateTo(10, timing(100));
  value.snapTo(12);
  await expect(pending).rejects.toBeInstanceOf(AnimationInterrupted);
  system.reducedMotion = () => true;
  await expect(value.animateTo(23, timing(100, 'linear', { reducedMotion: 'instant' }))).resolves.toMatchObject({
    value: 23,
  });
  const stopped = value.animateTo(22, timing(100));
  value.stop();
  await expect(stopped).rejects.toBeInstanceOf(AnimationInterrupted);
  const final = value.animateTo(20, timing(100));
  value.destroy();
  await expect(final).rejects.toBeInstanceOf(AnimationInterrupted);
  expect(() => value.animateTo(20, timing(100))).toThrow();
});

it('ignores stale compositor positions without leaking superseded promises', async () => {
  const commands: AnimatedValueCommand[] = [];
  const system = new AnimatedValueSystem(
    () => 0,
    (batch) => commands.push(...batch),
  );
  const value = new AnimatedValue(system, 0);
  const first = value.animateTo(15, timing(20));
  const second = value.animateTo(30, timing(20));
  system.event({ handle: value.handle, id: 2, phase: 'started', value: 8, velocity: 150 });
  system.event({ handle: value.handle, id: 1, phase: 'completed', value: 15, velocity: 0 });
  await expect(first).resolves.toMatchObject({ value: 15 });
  expect(value.value).toBe(8);
  system.event({ handle: value.handle, id: 2, phase: 'completed', value: 30, velocity: 0 });
  await expect(second).resolves.toMatchObject({ value: 30 });
  expect(commands.map((command) => command.op)).toEqual(['create', 'animate', 'animate']);
});

it('settles a completed run before retargeting between frames', async () => {
  let now = 0;
  const system = new AnimatedValueSystem(() => now);
  const value = new AnimatedValue(system, 0);
  const first = value.animateTo(80, timing(20, 'linear'));
  now = 25;
  const next = value.animateTo(20, timing(100, 'linear', { additive: true }));
  await expect(first).resolves.toEqual({ value: 80, velocity: 0 });
  system.tick((now = 125));
  await expect(next).resolves.toEqual({ value: 20, velocity: 0 });
});

it('accepts inline completion and ignores duplicate notifications', async () => {
  const system: AnimatedValueSystem = new AnimatedValueSystem(
    () => 0,
    (commands) => {
      for (const command of commands)
        if (command.op === 'animate')
          system.event({
            handle: command.handle,
            id: command.id,
            phase: 'completed',
            value: command.target,
            velocity: 0,
          });
    },
  );
  const value = new AnimatedValue(system, 10);
  await expect(value.animateTo(5, timing(0))).resolves.toMatchObject({ value: 5 });
  expect(value.isRunning).toBe(false);
  system.event({ handle: value.handle, id: 1, phase: 'started', value: 44, velocity: 2 });
  expect(value.value).toBe(5);
});

it('keeps the sampled endpoint on completion and between frames', async () => {
  for (const retarget of [false, true]) {
    let now = 0;
    const system = new AnimatedValueSystem(() => now);
    const value = new AnimatedValue(system, 0);
    const first = value.animateTo(100, timing(100, 'linear', { repeat: 1, autoreverse: true }));
    now = 200;
    const second = retarget ? value.animateTo(5, timing(50)) : undefined;
    if (!second) system.tick(now);
    expect(value.value).toBe(0);
    await expect(first).resolves.toEqual({ value: 0, velocity: 0 });
    value.destroy();
    if (second) await expect(second).rejects.toBeInstanceOf(AnimationInterrupted);
  }
});
it('freezes derived position and velocity when disposed', () => {
  const system = new AnimatedValueSystem(() => 0);
  const input = new AnimatedValue(system, 100);
  const derived = input.linear(2);
  derived.destroy();
  input.snapTo(20);
  derived.destroy();
  expect(derived.value).toBe(200);
  expect(derived.velocity).toBe(0);
});

it('settles stepped values at an absolute fractional clock boundary', async () => {
  const system = new AnimatedValueSystem(() => 24.1);
  const value = new AnimatedValue(system, 0);
  const done = value.animateTo(1, timing(1000, { steps: 1 }));
  system.tick(1024.099);
  expect(value.value).toBe(0);
  system.tick(1024.1);
  expect(value.value).toBe(1);
  expect(value.isRunning).toBe(false);
  await expect(done).resolves.toEqual({ value: 1, velocity: 0 });
});

it('resets on the exact accelerated repeat boundary without rounding the local clock', async () => {
  const start = 141.7;
  const system = new AnimatedValueSystem(() => start);
  const value = new AnimatedValue(system, 0);
  const done = value.animateTo(1, timing(1000, 'linear', { speed: 2.7, repeat: 1 }));
  system.tick(start + 1000 / 2.7);
  expect(value.value).toBe(0);
  system.tick(start + 2000 / 2.7);
  await expect(done).resolves.toEqual({ value: 1, velocity: 0 });
});
