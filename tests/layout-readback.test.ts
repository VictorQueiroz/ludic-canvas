import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { HostNode } from '../src/runtime/nodes.ts';
import { LayoutReadback } from '../src/runtime/layout-readback.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { FontBook } from '../src/gfx/font.ts';
import { FixedLayout } from './support/fixed-layout.ts';

function node(yoga: number) {
  const layout = new FixedLayout();
  vi.spyOn(layout, 'create').mockReturnValue(yoga);
  vi.spyOn(layout, 'setEnum').mockReturnValue();
  return new HostNode('view', { onLayout: vi.fn() }, { layout, fonts: new FontBook(), textScale: 1, invalidate() {} });
}

it('skips unchanged boxes but initializes replacements even with the same handle', async () => {
  const layout = await YogaLayout.load(readFileSync(new URL('../assets/layout.wasm', import.meta.url)));
  const incremental = vi.spyOn(layout, 'readChangedLayouts');
  const first = node(layout.create());
  const second = node(layout.create());
  const readback = new LayoutReadback();
  const read = (...nodes: HostNode[]) => {
    const changed = new Set<HostNode>();
    readback.update(layout, nodes, changed);
    return [...changed];
  };
  try {
    layout.calculate(first.yoga, 100, 50);
    layout.calculate(second.yoga, 200, 50);
    expect(read(first, second)).toEqual([first, second]);
    Object.freeze(first.box);
    expect(read(first, second)).toEqual([]);
    expect(incremental).toHaveLastReturnedWith(0);
    layout.calculate(second.yoga, 210, 50);
    expect(read(first, second)).toEqual([second]);
    expect(incremental).toHaveLastReturnedWith(1);
    expect(second.box.w).toBe(210);
    const replacement = node(first.yoga);
    expect(read(replacement, second)).toEqual([replacement]);
    expect(replacement.box.w).toBe(100);
    expect(read(second, replacement)).toEqual([]);
    expect(incremental).toHaveBeenCalledTimes(2);
    layout.calculate(first.yoga, 110, 50);
    expect(read(second, replacement)).toEqual([replacement]);
  } finally {
    layout.free(first.yoga);
    layout.free(second.yoga);
    layout.dispose();
  }
});

it('still reads all boxes with a bulk-only layout backend', () => {
  const readback = new LayoutReadback();
  const target = node(42);
  let width = 30;
  const layout = { readLayouts: (_: Uint32Array, out: Float32Array) => out.set([1, 2, width, 4]) };
  readback.update(layout, [target], new Set());
  width = 60;
  const changed = new Set<HostNode>();
  readback.update(layout, [target], changed);
  expect(changed.has(target)).toBe(true);
  expect(target.box).toEqual({ x: 1, y: 2, w: 60, h: 4 });
});
