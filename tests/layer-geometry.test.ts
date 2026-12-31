import { expect, it } from 'vitest';
import type { LayerProperties } from '../src/platform/contracts.ts';
import {
  layerBounds,
  layerTransform,
  unproject,
  verticalRange,
  type LayerTransform,
} from '../src/platform/layer-geometry.ts';
import { present } from '../src/present.ts';

const layer: LayerProperties = {
  x: 20,
  y: 40,
  w: 80,
  h: 40,
  anchorX: 0.5,
  anchorY: 0.5,
  scaleX: 1,
  scaleY: 1,
  translateX: 0,
  translateY: 0,
  rotation: 0,
  opacity: 1,
  cornerRadius: 0,
  clip: false,
};
const bounds = { x: 0, y: 0, w: 40, h: 20 };

it('converts device placement once, rotating clockwise after independent scales around the translated anchor', () => {
  const matrix = layerTransform(
    { ...layer, scaleX: 2, scaleY: 3, translateX: 10, translateY: -20, rotation: Math.PI / 2 },
    2,
  );
  // Fixed center (35,20); the top-left corner moves to (65,-20).
  const center = present(unproject(matrix, 35, 20), 'unproject()');
  expect(center.x).toBeCloseTo(20);
  expect(center.y).toBeCloseTo(10);
  const corner = present(unproject(matrix, 65, -20), 'unproject()');
  expect(corner.x).toBeCloseTo(0);
  expect(corner.y).toBeCloseTo(0);
  const box = layerBounds(matrix, bounds);
  expect(box.x).toBeCloseTo(5);
  expect(box.y).toBeCloseTo(-20);
  expect(box.w).toBeCloseTo(60);
  expect(box.h).toBeCloseTo(80);
});

it('composes a reflected child with a moving parent and preserves inline content offsets', () => {
  const parent: LayerTransform = [0, 2, -2, 0, 100, 10];
  const child = layerTransform({ ...layer, scaleX: -1, anchorX: 0 }, 2, parent);
  // (4,3) -> (6,23) in the parent -> (54,22) on screen.
  expect(unproject(child, 54, 22)).toEqual({ x: 4, y: 3 });
  expect(layerBounds(child, { x: 4, y: 3, w: 7, h: 9 })).toEqual({ x: 36, y: 8, w: 18, h: 14 });
});

it('rejects missing, singular and non-finite transforms rather than falling through to stale coordinates', () => {
  expect(unproject(undefined, 0, 0)).toBeUndefined();
  expect(unproject([1, 2, 3, 6, 0, 0], 1, 2)).toBeUndefined();
  expect(unproject([1, 0, 0, 1, Infinity, 0], 0, 0)).toBeUndefined();
  expect(unproject([1, 0, 0, NaN, 0, 0], 3, 5)).toBeUndefined();
});

it('measures reveal distances in the rotated viewport, not the screen Y axis', () => {
  const viewport: LayerTransform = [0, 2, -2, 0, 300, 20];
  // Screen x 120..180 corresponds to viewport y 90..60, even with a separately mirrored child.
  expect(verticalRange(viewport, [-3, 0, 0, 1, 180, 20], { x: 0, y: 0, w: 20, h: 40 })).toEqual({
    top: 60,
    bottom: 90,
  });
  expect(verticalRange(viewport, viewport, bounds)).toEqual({ top: 0, bottom: 20 });
});
