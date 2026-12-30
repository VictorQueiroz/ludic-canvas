import { expect, test } from 'vitest';
import { screenshotColors } from './browser/rendered-pixels.ts';

test.each([3, 4])('samples only the target across rows of a %i-channel screenshot', (channels) => {
  const pixels = Buffer.alloc(5 * 4 * channels, 255);
  const image = { pixels, channels, width: 5, height: 4 };
  const fill = [48, 64, 55];
  for (const index of [6, 7, 11]) pixels.set(fill, index * channels);
  const target = { x: 1, y: 1.375, width: 2, height: 2 };
  expect(screenshotColors(image, [fill], target)).toEqual({ counts: [3], pixels: 4, light: 1 });
  expect(screenshotColors(image, [fill])).toEqual({ counts: [3], pixels: 20, light: 17 });
  expect(() => screenshotColors(image, [fill], { ...target, x: 4 })).toThrow(/inside/);
});

test('a fractional box ending at the viewport edge contains only its own pixel centers', () => {
  const image = { pixels: Buffer.alloc(5 * 4 * 3, 255), channels: 3, width: 5, height: 4 };
  const fill = [48, 64, 55];
  for (const i of [7, 8, 9, 12, 13, 14, 17, 18, 19]) image.pixels.set(fill, i * 3);
  const clip = { x: 1.6, y: 0.6, width: 3.4, height: 3.4 };
  expect(screenshotColors(image, [fill], clip)).toEqual({ counts: [9], pixels: 9, light: 0 });
});

test('floating point noise cannot add light pixels or neighboring fill to a half-open sample', () => {
  const image = { pixels: Buffer.alloc(4 * 4 * 3, 255), channels: 3, width: 4, height: 4 };
  const fill = [48, 64, 55];
  for (const i of [0, 1, 4, 5]) image.pixels.set(fill, i * 3);
  for (const start of [0, 0.5, 0.5 + Number.EPSILON]) {
    const clip = { x: start, y: start, width: 2.0000000000000004, height: 2.0000000000000004 };
    expect(screenshotColors(image, [fill], clip)).toEqual({ counts: [4], pixels: 4, light: 0 });
  }
});

test('rejects out-of-bounds or empty samples before rounding can hide them', () => {
  const image = { pixels: Buffer.alloc(4 * 4 * 3), channels: 3, width: 4, height: 4 };
  const target = { x: 0, y: 0, width: 2, height: 2 };
  for (const change of [{ x: -0.1 }, { y: 2.1 }, { x: NaN }, { width: 0.25 }, { height: -1 }])
    expect(() => screenshotColors(image, [], { ...target, ...change })).toThrow(/inside/);
});
