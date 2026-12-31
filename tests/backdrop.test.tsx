import { test, vi, expect } from 'vitest';
import { View, DrawOp, type RenderContext } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { backdropRegion } from '../src/gfx/backdrop.ts';
import { roundedBox } from '../src/runtime/treatments.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';

test('bounds the backing image and copies only the pane plus its flare and filter samples', () => {
  const box = roundedBox(20, 20, 8);
  box.overhang.left = 14;
  expect(backdropRegion(100, 100, 1, 1, 30, 10, 20, 20, 4, box)).toEqual({ x: 6, y: 0, w: 54, h: 40 });
  expect(backdropRegion(100, 100, 2, 2, 30, 10, 20, 20, 4, box)).toEqual({ x: 12, y: 0, w: 88, h: 80 });
  expect(backdropRegion(100, 100, 1, 1, 130, 10, 20, 20, 4, box)).toBeUndefined();
  expect(backdropRegion(4096, 4097, 1, 1, 30, 10, 20, 20, 4, box)).toBeUndefined();
});

test('backdrop sampling is opt-in, scaled, and independent of fill commands', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ scale: 2 });
  onTestFinished(ui.destroy);
  const style = { width: 60, height: 30, borderRadius: 8, background: '#ff000080', opacity: 0.75, backdropBlur: 4 };
  const plain = await ui.render(<View style={style} />);
  expect(commands(plain, DrawOp.Rect).map((c) => c[9])).toEqual([16]);
  expect(ui.renderer.submittedQuads).toBe(1);
  const backdrop = vi.fn<NonNullable<RenderContext['backdrop']>>();
  Object.assign(ui.renderer, { backdrop });
  await ui.render(<View style={{ ...style, backdropBlur: 8 }} />);
  expect(backdrop).toHaveBeenCalledWith(0, 0, 120, 60, roundedBox(120, 60, 16), 16, 0.75);
  for (const backdropBlur of [NaN, Infinity, -2, 0]) await ui.render(<View style={{ ...style, backdropBlur }} />);
  expect(backdrop).toHaveBeenCalledOnce();
});

test('preserves a physical filtering margin on an undersampled axis', () => {
  const box = roundedBox(20, 30, 0);
  expect(backdropRegion(100, 100, 1, 0.25, 30, 100, 20, 30, 4, box)).toEqual({ x: 20, y: 21, w: 40, h: 16 });
});

test('a scaled pane shares its treatment with inner light without consuming the focus ring', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ scale: 2 });
  onTestFinished(ui.destroy);
  const backdrop = vi.fn<NonNullable<RenderContext['backdrop']>>();
  const innerGlow = vi.fn<NonNullable<RenderContext['innerGlow']>>();
  Object.assign(ui.renderer, { backdrop, innerGlow, surface: vi.fn() });
  await ui.render(
    <View
      focusable
      id="pane"
      role="button"
      label="Pane"
      style={{
        width: 80,
        height: 40,
        scale: 0.5,
        opacity: 0.5,
        backdropBlur: 6,
        edges: { top: { start: { shape: 'flare', radius: 8 } } },
        innerGlow: { sigma: 3, x: 40, y: 20, color: '#ffffff' },
      }}
    />,
  );
  expect(ui.root.focus('pane')).toBe(true);
  ui.advance(0); // Start the focus transition before sampling it.
  const frame = ui.advance(10);
  expect(commands(frame, DrawOp.Ring)).toHaveLength(1);
  const pane = present(backdrop.mock.lastCall, 'lastCall');
  expect(pane).toEqual([
    40,
    20,
    80,
    40,
    expect.objectContaining({ overhang: { left: 8, right: 0, top: 0, bottom: 0 } }),
    6,
    0.5,
  ]);
  expect(present(innerGlow.mock.lastCall, 'lastCall')[5]).toBe(pane[4]);
  expect(present(innerGlow.mock.lastCall, 'lastCall')[6]).toEqual([40, 20, 3, 0]);
  expect(backdrop.mock.invocationCallOrder[0]).toBeLessThan(nth(innerGlow.mock.invocationCallOrder, 0));
});
