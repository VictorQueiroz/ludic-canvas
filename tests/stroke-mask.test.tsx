import { expect, test } from 'vitest';
import { DrawOp, Image, rasterizeStrokeMask, type StrokeMask } from '../src/core.ts';
import { rasterizeStrokeMask as browserMask } from '../src/index.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';

const line = {
  points: [
    [0.5, 0.5],
    [4.5, 0.5],
  ],
} as const;
const mask: StrokeMask = { width: 5, height: 3, strokes: [line] };
const alpha = (rgba: Uint8Array) => [...rgba.filter((_, i) => i % 4 === 3)];

test('emits top-down white straight RGBA and scales subpixel stroke coverage', () => {
  const bytes = rasterizeStrokeMask({ ...mask, strokes: [{ ...line, width: 0.5, opacity: 0.5 }] }, 5, 3);
  expect([...bytes.slice(0, 4)]).toEqual([255, 255, 255, 64]);
  expect(alpha(bytes)).toEqual([64, 64, 64, 64, 64, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  expect(browserMask(mask, 5, 3)).toEqual(rasterizeStrokeMask(mask, 5, 3));
});

test('unions round segments inside a stroke and composites distinct strokes', () => {
  const stroke = {
    points: [
      [0.5, 0.5],
      [4.5, 0.5],
      [0.5, 0.5],
      [0.5, 0.5],
    ],
    opacity: 0.5,
  } as const;
  const one = alpha(rasterizeStrokeMask({ ...mask, strokes: [stroke] }, 5, 3));
  expect(one.slice(0, 5)).toEqual([128, 128, 128, 128, 128]);
  const two = alpha(rasterizeStrokeMask({ ...mask, strokes: [stroke, stroke] }, 5, 3));
  expect(two.slice(0, 5)).toEqual([192, 192, 192, 192, 192]);
});

test('flattens consecutive cubic curves without connecting their control points', () => {
  const arc: StrokeMask = {
    width: 9,
    height: 5,
    strokes: [
      {
        curve: 'cubic',
        points: [
          [0.5, 0.5],
          [0.5, 4.5],
          [4.5, 4.5],
          [4.5, 0.5],
          [4.5, 4.5],
          [8.5, 4.5],
          [8.5, 0.5],
        ],
      },
    ],
  };
  const pixels = alpha(rasterizeStrokeMask(arc, 9, 5));
  expect(pixels[0]).toBe(255);
  expect(pixels[4]).toBe(255);
  expect(pixels[8]).toBe(255);
  expect(pixels[3 * 9 + 2]).toBeGreaterThan(215);
  expect(pixels[3 * 9 + 6]).toBeGreaterThan(215);
  expect(pixels[4 * 9]).toBe(0);
  expect(pixels[2]).toBe(0);
});

test('centers both fits, clips outside geometry and fades after compositing', () => {
  const bar: StrokeMask = {
    width: 2,
    height: 4,
    strokes: [
      {
        width: 2,
        points: [
          [1, -100],
          [1, 100],
        ],
      },
    ],
  };
  const contained = alpha(rasterizeStrokeMask(bar, 4, 4));
  expect(contained).toEqual(Array(4).fill([0, 255, 255, 0]).flat());
  const cover = alpha(rasterizeStrokeMask({ ...bar, fit: 'cover', fadeEnd: 0.5 }, 4, 4));
  expect(cover).toEqual([191, 191, 191, 191, 64, 64, 64, 64, 0, 0, 0, 0, 0, 0, 0, 0]);
  expect(alpha(rasterizeStrokeMask({ ...mask, strokes: [] }, 1, 1))).toEqual([0]);
});

test('rejects malformed geometry, unbounded coordinates and excessive raster work', () => {
  for (const size of [0, -1, Infinity, NaN, 1.5, 8193]) expect(() => rasterizeStrokeMask(mask, size, 1)).toThrow();
  expect(() => rasterizeStrokeMask(mask, 2001, 2000)).toThrow();
  for (const invalid of [
    { width: 0 },
    { height: Infinity },
    { fit: 'fill' },
    { fadeEnd: -1 },
    { fadeEnd: 1.1 },
    { fadeEnd: NaN },
  ])
    expect(() => rasterizeStrokeMask({ ...mask, ...invalid } as StrokeMask, 2, 2)).toThrow();
  for (const bad of [
    { width: -1 },
    { width: NaN },
    { opacity: 1.5 },
    { points: [] },
    { curve: 'cubic' },
    { curve: 'arc' },
    {
      points: [
        [0, 1],
        [1, Infinity],
      ],
    },
    {
      points: [
        [1e30, 1],
        [1, 0],
      ],
    },
    { points: Array(65537).fill([0, 1]) },
  ])
    expect(() => rasterizeStrokeMask({ ...mask, strokes: [{ ...line, ...bad }] } as StrokeMask, 2, 2)).toThrow();
  const excessive = Array(200).fill({
    points: [
      [0, 0],
      [5, 3],
    ],
  });
  expect(() => rasterizeStrokeMask({ ...mask, strokes: excessive }, 600, 500)).toThrow(/work/i);
});

test('uploads and retires a generated mask through the existing image lifecycle', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ blankImages: true, retainFrame: true });
  onTestFinished(ui.destroy);
  const src = ui.root.createImage(rasterizeStrokeMask(mask, 5, 3), 5, 3);
  const frame = await ui.render(<Image src={src} style={{ width: 5, height: 3, tint: '#00ff00' }} />);
  expect(commands(frame, DrawOp.Image)).toHaveLength(1);
  expect(frame.resources[0]).toMatchObject({ width: 5, height: 3, bytes: 60 });
  await ui.render(null);
  ui.root.releaseImage(src);
  expect(ui.pictures.size).toBe(0);
});

test('long thin segments cost a narrow strip instead of their whole bounding box', () => {
  const zigzag: StrokeMask = {
    width: 1024,
    height: 1024,
    strokes: [{ points: Array.from({ length: 40 }, (_, i) => (i % 2 ? [1023.5, 1023.5] : [0.5, 0.5])) }],
  };
  const pixels = rasterizeStrokeMask(zigzag, 1024, 1024);
  expect(pixels[3]).toBe(255);
  expect(pixels.at(-1)).toBe(255);
  expect(pixels[1023 * 4 + 3]).toBe(0);
});
