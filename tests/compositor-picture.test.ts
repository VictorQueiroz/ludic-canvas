import { expect, it } from 'vitest';
import {
  above,
  blurs,
  clocked,
  covers,
  extentOf,
  headerOf,
  reaches,
  readLayers,
  sameBody,
  within,
  type Poses,
} from '../src/browser/compositor/picture.ts';
import type { LayerProperties } from '../src/platform/contracts.ts';
import { RecordingRenderer } from '../src/platform/commands.ts';
import { DrawOp } from '../src/platform/draw-ops.ts';
import { layerTransform } from '../src/platform/layer-geometry.ts';

const white = [1, 1, 1, 1] as const;
const none = { left: 0, right: 0, top: 0, bottom: 0 };
const layer = (more: Partial<LayerProperties> = {}) => ({
  ...{ x: 0, y: 0, w: 50, h: 50, anchorX: 0, anchorY: 0, opacity: 1, translateX: 0, translateY: 0 },
  ...{ scaleX: 1, scaleY: 1, rotation: 0, cornerRadius: 0, clip: false },
  ...more,
});
const poses: Poses = (_, header) => [layerTransform(headerOf(header), 1)];
function picture(draw: (renderer: RecordingRenderer) => void) {
  const renderer = new RecordingRenderer({ version: 2, surfaceTreatments: true, effects: true });
  renderer.begin(400, 200, 0);
  draw(renderer);
  renderer.end();
  return renderer.frame.commands.slice();
}
/** A panel at 100, with another layer in it, and a bar drawn later. */
const panel = (inner = 20, bar = 300) =>
  picture((to) => {
    to.openLayer?.(1, layer({ translateX: 100 }));
    to.rect(0, 0, 60, 40, white);
    to.openLayer?.(2, layer({ translateX: inner }));
    to.rect(0, 50, 60, 10, white);
    to.closeLayer?.();
    to.closeLayer?.();
    to.rect(bar, 0, 10, 200, white);
  });

it('finds layers, what they draw and how they nest', () => {
  const layers = readLayers(panel());
  expect([...layers.keys()].sort()).toEqual([0, 1, 2]);
  expect(layers.get(2)?.parent).toBe(1);
  expect(within(layers, 2, 1)).toBe(true);
  expect(within(layers, 1, 2)).toBe(false);
  const extent = extentOf(layers, 1, poses);
  // One pixel of room on each side is for soft edges.
  expect(extent).toEqual({ x: -1, y: -1, w: 82, h: 62 });
  expect(extentOf(readLayers(picture(() => {})), 0, poses)).toBeUndefined();
});

it('tells what is drawn over a layer later', () => {
  const layers = readLayers(panel());
  expect(covers(layers, 1, { x: 100, y: 0, w: 80, h: 60 }, poses)).toBe(false);
  expect(covers(layers, 1, { x: 250, y: 0, w: 80, h: 60 }, poses)).toBe(true);
  // The bar is over the inner layer too, and the panel under it is not.
  expect(covers(layers, 2, { x: 120, y: 0, w: 60, h: 60 }, poses)).toBe(false);
  expect(covers(layers, 2, { x: 280, y: 0, w: 60, h: 60 }, poses)).toBe(true);
});

it('follows what is drawn later while it moves', () => {
  const layers = readLayers(
    picture((to) => {
      to.openLayer?.(1, layer());
      to.rect(0, 0, 60, 40, white);
      to.closeLayer?.();
      to.openLayer?.(2, layer({ translateX: 300 }));
      to.rect(0, 0, 10, 40, white);
      to.closeLayer?.();
    }),
  );
  const at =
    (...places: number[]): Poses =>
    (id, header) =>
      (id === 2 ? places : [0]).map((translateX) => layerTransform({ ...headerOf(header), translateX }, 1));
  const [later, ...more] = above(layers, 1, poses);
  expect(more).toEqual([]);
  if (!later) throw new Error('Nothing is drawn later');
  const area = { x: 100, y: 0, w: 20, h: 40 };
  expect([300, 105, 0].map((x) => reaches(layers, later, area, at(x)))).toEqual([false, true, false]);
  // Every place at once.
  expect(reaches(layers, later, area, at(300, 200, 0))).toBe(true);
  expect(above(layers, 2, poses)).toEqual([]);
});

it('compares what layers draw, not where they are', () => {
  const before = readLayers(panel());
  expect(sameBody(before, readLayers(panel(20, 200)), 1)).toBe(true);
  // An inner layer's place is part of what the outer one shows.
  expect(sameBody(before, readLayers(panel(30)), 1)).toBe(false);
  expect(sameBody(before, readLayers(panel(30)), 2)).toBe(true);
  expect(sameBody(before, readLayers(picture(() => {})), 1)).toBe(false);
});

it('keeps the layers that a later picture only names', () => {
  const before = readLayers(panel());
  const header = before.get(1)?.header ?? [];
  const again = new Float32Array(header);
  again[0] = DrawOp.LayerReuse;
  const layers = readLayers(again, before);
  expect([...layers.keys()].sort()).toEqual([0, 1, 2]);
  expect(layers.get(2)?.parent).toBe(1);
  expect(extentOf(layers, 1, poses)).toEqual({ x: -1, y: -1, w: 82, h: 62 });
});

it('knows layers that blur what is behind them', () => {
  const layers = readLayers(
    picture((to) => {
      to.openLayer?.(1, layer());
      to.openLayer?.(2, layer());
      to.backdrop?.(10, 20, 30, 40, { flags: 4096, radii: [0, 0, 0, 0], overhang: none }, 4, 1);
      to.closeLayer?.();
      to.closeLayer?.();
      to.openLayer?.(3, layer());
      to.closeLayer?.();
    }),
  );
  expect([1, 2, 3].map((id) => blurs(layers, id))).toEqual([true, true, false]);
  expect(extentOf(layers, 2, poses)).toEqual({ x: 9, y: 19, w: 32, h: 42 });
});

it('knows layers that change by themselves', () => {
  const glowing = (pulse: number) =>
    readLayers(
      picture((to) => {
        to.openLayer?.(1, layer());
        to.openLayer?.(2, layer());
        to.glow(10, 10, 5, 5, white, 3, pulse);
        to.closeLayer?.();
        to.closeLayer?.();
      }),
    );
  expect(clocked(glowing(0), 1)).toBe(false);
  expect(clocked(glowing(1), 1)).toBe(true);
});
