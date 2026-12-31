import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Font, FontBook, shapeKey, cachedShape } from '../src/gfx/font.ts';
it('expires retained run identities on replacement, independently for each root', () => {
  const metrics = JSON.parse(readFileSync('assets/default-font.json', 'utf8'));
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
  expect(cachedShape(a, shapeKey(first)!)).toBeUndefined();
  expect(b.shape('AV', style)).toBe(other);
  for (let i = 0; i < 2000; i++) a.shape(String(i), style);
  expect(cachedShape(a, shapeKey(next)!)).toBeUndefined();
  expect(a.shape('AV', style)).toEqual(first);
});
