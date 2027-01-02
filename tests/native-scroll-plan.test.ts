import { expect, it } from 'vitest';
import { coverageBytes, planNativeTiles, NATIVE_SCROLL_BUDGET, shareOf } from '../src/browser/native-scroll-plan.ts';
import { present } from '../src/present.ts';

it('covers fractional offsets and preserves bounded overscan at both ends', () => {
  for (const offset of [-40, 0, 239.75, 5001.5, 100000]) {
    const plan = present(planNativeTiles(320, 240, 8000, offset, 2, 240, NATIVE_SCROLL_BUDGET), 'tile plan');
    const at = Math.max(0, Math.min(offset, 7760));
    expect(plan.start).toBeLessThanOrEqual(at);
    expect(plan.end).toBeGreaterThanOrEqual(at + 240);
    expect(plan.indices.length).toBeLessThanOrEqual(4);
    expect(plan.bytes).toBeLessThanOrEqual(NATIVE_SCROLL_BUDGET);
  }
});

it('spends the whole budget on tiles ahead when asked to', () => {
  const plan = (offset: number, heading: -1 | 0 | 1) =>
    present(planNativeTiles(400, 600, 20_000, offset, 2, 256, NATIVE_SCROLL_BUDGET, heading), 'tile plan');
  // 10 tiles of 800 x 512 pixels fit. Three or four of them are visible.
  for (const offset of [0, 100, 5000, 19_400])
    for (const heading of [-1, 0, 1] as const) {
      const { start, end, indices, bytes } = plan(offset, heading);
      expect(start).toBeLessThanOrEqual(offset);
      expect(end).toBeGreaterThanOrEqual(Math.min(20_000, offset + 600));
      expect(indices).toHaveLength(10);
      expect(bytes).toBeLessThanOrEqual(NATIVE_SCROLL_BUDGET);
    }
  expect(plan(5120, 1).indices[0]).toBe(19);
  expect(plan(5120, -1).indices.at(-1)).toBe(23);
  expect(plan(5120, 0).indices[0]).toBe(17);
  // Four tiles fit, and four can be visible. Whether that is enough is the same everywhere.
  for (let at = 0; at < 1000; at += 50)
    expect(planNativeTiles(900, 600, 8000, at, 2, 256, NATIVE_SCROLL_BUDGET, 0)?.indices).toHaveLength(4);
  for (let at = 0; at < 1000; at += 50)
    expect(planNativeTiles(900, 600, 8000, at, 2, 256, NATIVE_SCROLL_BUDGET / 2, 0)).toBeUndefined();
  // Content that fits is drawn whole.
  const small = present(planNativeTiles(400, 600, 1000, 0, 2, 256, NATIVE_SCROLL_BUDGET, 1), 'tile plan');
  expect(small.indices).toEqual([0, 1, 2, 3]);
});

it('keeps what is visible when nothing is to spare for tiles ahead', () => {
  const tile = 800 * 256 * 4;
  for (const spare of [0, 1, 2])
    for (let offset = 0; offset < 1000; offset += 20)
      for (const heading of [-1, 0, 1] as const) {
        const budget = tile * (4 + spare);
        const plan = present(planNativeTiles(400, 300, 8000, offset, 2, 128, budget, heading), 'tile plan');
        expect(plan.start).toBeLessThanOrEqual(offset);
        expect(plan.end).toBeGreaterThanOrEqual(offset + 300);
        expect(plan.bytes).toBeLessThanOrEqual(budget);
      }
});

it('leaves every region what it needs before one gets more', () => {
  expect(shareOf(100, [10])).toBe(100);
  expect(shareOf(100, [10, 30])).toBe(40);
  expect(shareOf(40, [10, 30])).toBe(10);
  // One that has no room anyway takes nothing from the others.
  expect(shareOf(100, [10, 200, 30])).toBe(40);
  expect(shareOf(100, [200, 30])).toBe(100);
  // What counts as enough is the same for the plan.
  const need = coverageBytes(400, 300, 20_000, 2, 128);
  expect(planNativeTiles(400, 300, 20_000, 220, 2, 128, need, 1)).toBeDefined();
  expect(planNativeTiles(400, 300, 20_000, 220, 2, 128, need - 1, 1)).toBeUndefined();
});

it('rejects invalid geometry and surfaces without room for compositor coverage', () => {
  expect(planNativeTiles(320, 240, 8000, 0, 2, 240, 100)).toBeUndefined();
  expect(planNativeTiles(320, 240, 200, 0, 2, 240, NATIVE_SCROLL_BUDGET)).toBeUndefined();
  expect(planNativeTiles(NaN, 240, 8000, 0, 2, 240, NATIVE_SCROLL_BUDGET)).toBeUndefined();
  expect(planNativeTiles(320, 240, 8000, 0, 2, 0, NATIVE_SCROLL_BUDGET)).toBeUndefined();
});
