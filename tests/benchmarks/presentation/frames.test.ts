import { expect, test } from 'vitest';
import { decode, match } from './frames.ts';

test('reads fractional coverage and a worker sequence cell, rejecting blank pictures', () => {
  const pixels = new Uint8ClampedArray(300 * 150 * 4).fill(255);
  expect(decode(pixels)).toBeNull();
  function red(x: number, y: number, value = 0) {
    pixels[(300 * y + x) * 4] = value;
  }
  red(20, 50, 64);
  for (let x = 21; x < 36; x++) red(x, 50);
  red(36, 50, 191);
  red(14, 123);
  const pose = decode(pixels);
  expect(pose?.id).toBe(579);
  expect(pose?.x).toBeCloseTo(28.25);
  red(2, 96);
  expect(decode(pixels)).toBeNull();
});

test('distinguishes restart poses, rejects conflicting markers and retains clock skew', () => {
  const result = match(
    [
      { id: 512, x: 20, at: 10 },
      { id: 0, x: 20, at: 30 },
    ],
    [
      { at: 15, pose: { id: 512, x: 40 } },
      { at: 29.75, pose: { id: 0, x: 20 } },
    ],
  );
  expect(result.unmatched).toBe(1);
  expect(result.lost).toEqual([512]);
  expect(result.firstPresented).toBe(29.75);
  expect(result.delays).toEqual([-0.25]);
});

test('counts a seeded miss, stale repeat and inversion without counting an idle repeat', () => {
  const submissions = [0, 1, 2, 3].map((id) => ({ id, x: 20, at: id * 10 }));
  const pictures = [
    [0, 1],
    [0, 2],
    [0, 12],
    [3, 32],
    [2, 35],
  ].map(([id = 0, at = 0]) => ({ at, pose: { id, x: 20 } }));
  const result = match(submissions, pictures);
  expect(result.lost).toEqual([1]);
  expect(result.duplicates).toBe(1);
  expect(result.orderErrors).toBe(1);
  expect(result.delays).toEqual([1, 2, 15]);
  expect(result.depth).toEqual([1, 1, 2, 3]);
});
