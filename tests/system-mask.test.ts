import { afterEach, expect, it, vi } from 'vitest';
import { createSystemTextMask } from '../src/browser/system-text-mask.ts';

function drawing() {
  const rows: string[] = [];
  const measureText = vi.fn((value: string) => ({ width: [...value].length * 10 }));
  const context = {
    setTransform: vi.fn(),
    measureText,
    fillText(value: string) {
      rows.push(value);
    },
    fillRect: vi.fn(),
  };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
  return { rows, context };
}

afterEach(() => vi.unstubAllGlobals());
const options = { width: 20, fontSize: 10, lineHeight: 15, maxLines: 3 };

it('keeps explicit breaks, clusters and a fixed logical box even when truncating', () => {
  const { rows, context } = drawing();
  const mask = createSystemTextMask('A\u0301B\r\n\r👨‍👩‍👧', { ...options, pixelRatio: 1.25 });
  expect(rows.filter(Boolean)).toEqual(['A\u0301', 'B']);
  expect(mask).toMatchObject({
    width: 20,
    height: 45,
    lineCount: 3,
    truncated: true,
    canvas: { width: 25, height: 57 },
  });
  expect(context.setTransform).toHaveBeenCalledWith(1.25, 0, 0, 57 / 45, 0, 0);
  const second = createSystemTextMask('👨‍👩‍👧C', options);
  expect(second.canvas).not.toBe(mask.canvas);
  expect(second).toMatchObject({ lineCount: 2, truncated: false });
  expect(rows.slice(-2)).toEqual(['👨‍👩‍👧', 'C']);
});
it('bounds long-line measurement work and clamps both backing axes together', () => {
  const { context } = drawing();
  const mask = createSystemTextMask('A'.repeat(8192), { ...options, width: 8192, pixelRatio: 1e100 });
  expect(mask.canvas).toMatchObject({ width: 1024, height: 6 });
  expect(context.measureText.mock.calls.length).toBeLessThan(100);
  expect(mask.truncated).toBe(true);
});
it('rejects invalid sizes and unbounded inputs before allocating a canvas', () => {
  for (const bad of [
    { width: NaN },
    { width: 0 },
    { width: Number.MIN_VALUE },
    { fontSize: 2048 },
    { lineHeight: 5 },
    { width: 8193 },
    { fontSize: -1 },
    { maxLines: 1.5 },
    { maxLines: 257 },
    { lineHeight: 0 },
    { maxLines: 100, lineHeight: 100 },
    { pixelRatio: Infinity },
    { pixelRatio: 0 },
  ])
    expect(() => createSystemTextMask('A', { ...options, ...bad })).toThrow(RangeError);
  expect(() => createSystemTextMask('A'.repeat(8193), options)).toThrow(RangeError);
});
