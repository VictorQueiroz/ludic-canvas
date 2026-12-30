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
