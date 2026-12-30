import { expect, test } from 'vitest';
import { PanGlide, type Point } from '../../src/motion/index.ts';

function launch(position: Point, start = 0) {
  const glide = new PanGlide();
  glide.start(start);
  glide.track(16, -8, start + 16);
  expect(glide.release(position, start + 16)).toBe(true);
  return glide;
}

test('a glide projects a signed two-axis release and settles the shorter axis first', () => {
  const position = { x: 10, y: 20 };
  const glide = launch(position);
  expect(glide.tick(position, 16)).toBe(true);
  expect(position).toEqual({ x: 10, y: 20 });
  expect(glide.tick(position, 96)).toBe(true);
  expect(position.x).toBeCloseTo(10 + 56 * (1 - Math.exp(-1)), 10);
  expect(position.y).toBeCloseTo(20 - 28 * (1 - Math.exp(-1)), 10);
  expect(glide.tick(position, 366)).toBe(true);
  expect(position.y).toBe(-8);
  expect(position.x).toBeLessThan(66);
  expect(glide.tick(position, 396)).toBe(false);
  expect(position).toEqual({ x: 66, y: -8 });
  position.x = 100;
  expect(glide.tick(position, 800)).toBe(false);
  expect(position.x).toBe(100);
});

test('the same absolute time gives the same result across sparse and dense frame schedules', () => {
  const sample = (step: number) => {
    const position = { x: 0, y: 0 };
    const glide = launch(position, 10000);
    for (let t = 10016; t < 10200; t += step) glide.tick(position, t);
    glide.tick(position, 10200);
    return position;
  };
  expect(sample(1000)).toEqual(sample(1000 / 60));
  expect(sample(1000 / 120)).toEqual(sample(1000 / 60));
});

test('clamps before blending each velocity sample, with an eight millisecond floor', () => {
  const position = { x: 0, y: 0 };
  const glide = new PanGlide();
  glide.start(0);
  glide.track(800, -8, 1);
  glide.track(-16, 800, 17);
  expect(glide.release(position, 92)).toBe(true);
  expect(glide.tick(position, 1000)).toBe(false);
  expect(position.x).toBeCloseTo(80 * (0.3 * 0.7 * 3 - 0.7), 10);
  expect(position.y).toBeCloseTo(80 * (-0.3 * 0.7 + 0.7 * 3), 10);
});

test('rejects stationary, slow and stale releases but applies the speed threshold to both axes together', () => {
  const position = { x: 0, y: 0 };
  const glide = new PanGlide();
  glide.start(0);
  expect(glide.release(position, 1)).toBe(false);
  glide.start(100);
  glide.track(1, 0, 110);
  expect(glide.release(position, 110)).toBe(false);
  glide.start(200);
  glide.track(10, 10, 210);
  expect(glide.release(position, 286)).toBe(false);
  glide.start(300);
  glide.track(1, 1, 310);
  expect(glide.release(position, 310)).toBe(true);
});

test('a new gesture, cancellation or a replacement position interrupts without writing into the new owner', () => {
  const position = { x: 0, y: 0 };
  const glide = launch(position);
  const next = { ...position };
  expect(glide.tick(next, 96)).toBe(false);
  expect(glide.tick(position, 96)).toBe(false);
  expect(position).toEqual({ x: 0, y: 0 });
  expect(next).toEqual(position);
  const other = launch(position);
  other.start(50);
  expect(other.tick(position, 51)).toBe(false);
  other.track(0, -10, 60);
  expect(other.release(position, 60)).toBe(true);
  other.tick(position, 95);
  expect(position.x).toBe(0);
  expect(position.y).toBeLessThan(0);
  const before = { ...position };
  other.stop();
  expect(other.tick(position, 210)).toBe(false);
  expect(position).toEqual(before);
});

test('reduced motion at release or during playback leaves the last directly manipulated or painted position', () => {
  const position = { x: 30, y: 40 };
  const glide = new PanGlide();
  glide.start(0);
  glide.track(24, -8, 16);
  expect(glide.release(position, 16, true)).toBe(false);
  expect(glide.tick(position, 50)).toBe(false);
  expect(position).toEqual({ x: 30, y: 40 });
  const ongoing = launch(position);
  ongoing.tick(position, 96);
  const before = { ...position };
  expect(ongoing.tick(position, 112, true)).toBe(false);
  expect(ongoing.tick(position, 300)).toBe(false);
  expect(position).toEqual(before);
});

test('late frames never rewind and invalid input cannot seed another release', () => {
  const position = { x: 0, y: 0 };
  const glide = launch(position);
  glide.tick(position, 96);
  const before = { ...position };
  expect(glide.tick(position, 64)).toBe(true);
  expect(position).toEqual(before);
  expect(glide.tick(position, NaN)).toBe(false);
  expect(position).toEqual(before);
  for (const [dx, time] of [
    [10, 99],
    [Infinity, 115],
  ] as const) {
    glide.start(100);
    glide.track(10, 0, 110);
    glide.track(dx, 0, time);
    expect(glide.release(position, 120)).toBe(false);
  }
  glide.start(130);
  glide.track(8, 8, 138);
  glide.stop();
  expect(glide.release(position, 139)).toBe(false);
});

test('a small movement after a pause cannot revive old momentum on either axis', () => {
  const glide = new PanGlide();
  const position = { x: 0, y: 0 };
  glide.start(0);
  glide.track(48, -48, 16);
  glide.track(-1, 1, 1016);
  expect(glide.release(position, 1016)).toBe(false);
  expect(glide.tick(position, 2016)).toBe(false);
  expect(position).toEqual({ x: 0, y: 0 });
});
