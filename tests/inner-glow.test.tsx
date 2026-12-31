import { test, vi, expect } from 'vitest';
import { View, DrawOp, type RenderContext } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { present } from '../src/present.ts';

const style = {
  width: 48,
  height: 36,
  background: '#0000ff',
  borderColor: '#ffffff',
  borderRadius: 8,
  opacity: 0.5,
  innerGlow: { color: '#ff0000', x: 10, y: 5, sigma: 4, floor: 0.25, edgeFade: 6 },
};

test('scales light geometry, premultiplies opacity, and skips invalid samples', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ scale: 2 });
  onTestFinished(ui.destroy);
  const innerGlow = vi.fn<NonNullable<RenderContext['innerGlow']>>();
  Object.assign(ui.renderer, { innerGlow });
  await ui.render(<View style={style} />);
  expect(innerGlow).toHaveBeenCalledWith(
    0,
    0,
    96,
    72,
    [0.5, 0, 0, 0.5],
    expect.objectContaining({ radii: [16, 16, 16, 16] }),
    [20, 10, 8, 0.25],
    12,
  );
  for (const sigma of [-1, 0, NaN, Infinity]) {
    await ui.render(<View style={{ ...style, innerGlow: { ...style.innerGlow, sigma } }} />);
  }
  expect(innerGlow).toHaveBeenCalledOnce();
});

test('renderers without inner lighting keep their original fill and border', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const frame = await ui.render(<View style={style} />);
  expect(commands(frame, DrawOp.Rect).map((c) => c[9])).toEqual([8]);
  expect(commands(frame, DrawOp.Ring).map((c) => c[9])).toEqual([8]);
  expect(ui.renderer.submittedQuads).toBe(2);
});

test('retained paint follows pointer movement and returns to the floor on touch cancellation', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true, scale: 2 });
  onTestFinished(ui.destroy);
  const innerGlow = vi.fn<NonNullable<RenderContext['innerGlow']>>();
  Object.assign(ui.renderer, { innerGlow });
  await ui.render(
    <View>
      <View
        style={{ width: 80, height: 40, innerGlow: { followPointer: true, color: '#ff0000', floor: 0.25, sigma: 8 } }}
      />
    </View>,
  );
  expect(present(innerGlow.mock.lastCall, 'lastCall')[4]).toEqual([0.25, 0, 0, 0.25]);
  ui.host.dispatch({ type: 'pointerdown', pointerType: 'touch', x: 8, y: 12 });
  ui.at(1);
  expect(present(innerGlow.mock.lastCall, 'lastCall')[6]).toEqual([16, 24, 16, 0.25]);
  ui.host.dispatch({ type: 'pointermove', pointerType: 'touch', x: 9, y: 10 });
  ui.at(2);
  expect(present(innerGlow.mock.lastCall, 'lastCall')[6]).toEqual([18, 20, 16, 0.25]);
  ui.host.dispatch({ type: 'pointercancel', pointerType: 'touch', x: 9, y: 10 });
  ui.at(3);
  expect(present(innerGlow.mock.lastCall, 'lastCall')[4]).toEqual([0.25, 0, 0, 0.25]);
});
