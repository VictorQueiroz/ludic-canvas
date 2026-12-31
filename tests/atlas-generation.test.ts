import { expect, it } from 'vitest';
import { Font, FontBook, shapeKey, cachedShape } from '../src/gfx/font.ts';
import { present } from '../src/present.ts';
import { defaultMetrics } from './support/json.ts';
it('expires retained run identities on replacement, independently for each root', () => {
  const metrics = defaultMetrics();
  const font = () => new Font('ui', 0, metrics, { ...metrics.atlas, handle: {}, bytes: 0 });
  const a = new FontBook(),
    b = new FontBook(),
    shared = font();
  a.add(shared);
  b.add(shared);
  const style = { font: 'ui', size: 16 };
  const first = a.shape('AV', style),
    other = b.shape('AV', style);
  a.replace(font());
  const next = a.shape('AV', style);
  expect(next).not.toBe(first);
  expect(cachedShape(a, present(shapeKey(first), 'shape key'))).toBeUndefined();
  expect(b.shape('AV', style)).toBe(other);
  for (let i = 0; i < 2000; i++) a.shape(String(i), style);
  expect(cachedShape(a, present(shapeKey(next), 'shape key'))).toBeUndefined();
  expect(a.shape('AV', style)).toEqual(first);
});
