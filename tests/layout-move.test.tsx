import { test, expect, vi } from 'vitest';
import { View, DrawOp, RecordingRenderer, defaultPlatformMotion, type ViewProps } from '../src/core.ts';
import { Painter } from '../src/runtime/paint.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';

const linear = { type: 'timing', duration: 100, curve: 'linear' } as const;
const box = (top: number, props: ViewProps = {}) => (
  <View style={{ width: 40, height: 20, top, background: '#ff8800' }} focusable label="Marker" {...props} />
);
const y = (frame: ReturnType<ReturnType<typeof createMotionHarness>['frame']>) =>
  nth(nth(commands(frame, DrawOp.Rect), 0), 2);

test('a move added at the layout commit starts at the previous location and controls input', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(() => ui.destroy());
  await ui.render(box(10));
  expect(y(await ui.render(box(110, { move: linear })))).toBe(10);
  expect(y(ui.at(50))).toBe(60);
  expect(ui.root.isPointerOverUI({ x: 5, y: 65 })).toBe(true);
  expect(ui.root.isPointerOverUI({ x: 5, y: 115 })).toBe(false);
  expect(y(await ui.render(box(10, { move: linear })))).toBe(60);
  expect(y(ui.at(100))).toBe(35);
  expect(y(ui.at(150))).toBe(10);
});

test('an active move survives removing the prop and composes with a departing fade', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  const exit = { opacity: 0, animation: linear };
  await ui.render(box(0));
  await ui.render(box(100, { move: linear, exit }));
  ui.at(20);
  await ui.render(box(100, { exit }));
  expect(y(ui.at(40))).toBe(40);
  await ui.render(null);
  const frame = ui.at(70);
  expect(y(frame)).toBe(70);
  expect(nth(commands(frame, DrawOp.Rect), 0)[8]).toBeCloseTo(0.7);
  expect(commands(ui.at(140), DrawOp.Rect)).toHaveLength(0);
});

test('a spring carries velocity through a new layout target', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  const move = { type: 'spring', response: 300, dampingFraction: 0.8 } as const;
  await ui.render(box(0));
  await ui.render(box(100, { move }));
  const before = y(ui.at(49));
  const at = y(ui.at(50));
  expect(at).toBeGreaterThan(before);
  expect(y(await ui.render(box(120, { move })))).toBeCloseTo(at);
  expect(y(ui.at(51)) - at).toBeCloseTo(at - before, 1);
});

test('a resized viewport and moving ancestors are not row moves', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  const stack = (top: number, child: number) => (
    <View style={{ top, width: 150, height: 150 }}>{box(child, { move: linear })}</View>
  );
  await ui.render(stack(0, 0));
  expect(y(await ui.render(stack(30, 0)))).toBe(30);
  ui.host.resize(500, 300);
  expect(y(await ui.render(stack(30, 50)))).toBe(80);
});

test('reduced motion skips moves unless explicitly kept', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ reducedMotion: true });
  onTestFinished(() => ui.destroy());
  await ui.render(box(0));
  expect(y(await ui.render(box(50, { move: linear })))).toBe(50);
  expect(y(await ui.render(box(100, { move: { ...linear, reducedMotion: 'keep' } })))).toBe(50);
  expect(y(ui.at(50))).toBe(75);
});

test('entry and consecutive sibling moves keep their independent clocks', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  const row = (top: number) => box(top, { move: linear, enter: { translateY: 40, animation: linear } });
  await ui.render(row(100));
  expect(y(ui.at(25))).toBe(130);
  expect(y(await ui.render(row(60)))).toBe(130);
  expect(y(ui.at(50))).toBe(110);
  expect(y(await ui.render(row(20)))).toBe(110);
  expect(y(ui.at(100))).toBe(55);
  expect(y(ui.at(150))).toBe(20);
});

test('an interaction blend samples once while layout moves through a scaled parent', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const scene = (top: number) => (
    <View style={{ width: 200, height: 200, scale: 0.5 }}>
      {box(top, { move: linear, pressStyle: { opacity: 0.25 }, onPress: () => {} })}
    </View>
  );
  await ui.render(scene(0));
  ui.host.dispatch({ type: 'pointerdown', pointerId: 1, pointerType: 'mouse', x: 55, y: 55, button: 0 });
  await ui.render(scene(100));
  const at = ui.at(50);
  expect(y(at)).toBe(75);
  const opacity = nth(nth(commands(at, DrawOp.Rect), 0), 8);
  expect(opacity).toBeLessThan(1);
  expect(opacity).toBeGreaterThan(0.25);
  const repeated = ui.at(50);
  expect(y(repeated)).toBe(75);
  expect(nth(commands(repeated, DrawOp.Rect), 0)[8]).toBe(opacity);
  expect(y(ui.at(100))).toBe(100);
});

const fade = { opacity: 0, animation: linear };
function reject(ui: ReturnType<typeof createMotionHarness>) {
  vi.spyOn(ui.renderer, 'submit').mockImplementationOnce(() => {
    throw Error('rejected');
  });
}

test.for([false, true])(
  'only accepted positions can retarget a move (armed: %s)',
  async (armed, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const tile = (top: number) => box(top, { move: linear, exit: armed ? fade : undefined });
    await ui.render(tile(0));
    reject(ui);
    await expect(ui.render(tile(100))).rejects.toThrow('rejected');
    expect(y(ui.at(25))).toBe(0);
    expect(y(ui.at(50))).toBe(25);
    reject(ui);
    await expect(ui.render(tile(150))).rejects.toThrow('rejected');
    ui.clock.set(75);
    expect(y(await ui.render(tile(80)))).toBe(50);
    expect(y(ui.at(125))).toBe(65);
    expect(y(ui.at(175))).toBe(80);
  },
);

test('rejecting a resize does not turn its retry into a layout animation', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const scene = <View move={linear} style={{ top: '50%', width: 10, height: 10, background: '#fff' }} />;
  expect(y(await ui.render(scene))).toBe(150);
  ui.host.resize(400, 400);
  reject(ui);
  expect(() => ui.at(25)).toThrow('rejected');
  expect(y(ui.at(50))).toBe(200);
  expect(y(ui.at(75))).toBe(200);
});

test('a returning owner resumes the placement shown during its fade, even after a rejected revival', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const tile = (top: number) => box(top, { move: linear, exit: fade });
  await ui.render(tile(0));
  await ui.render(tile(100));
  expect(y(ui.at(20))).toBe(20);
  await ui.render(null);
  expect(y(ui.at(40))).toBe(40);
  reject(ui);
  ui.clock.set(50);
  await expect(ui.render(tile(110))).rejects.toThrow('rejected');
  expect(y(ui.at(60))).toBe(40);
  expect(y(ui.at(110))).toBe(75);
  expect(y(ui.at(160))).toBe(110);
});

test('moving descendants freeze during an ancestor exit and resume after a keyed return', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const scene = (top: number) => (
    <View key="group" exit={{ translateY: 40, animation: linear }}>
      {box(top, { move: linear })}
    </View>
  );
  await ui.render(scene(0));
  await ui.render(scene(100));
  expect(y(ui.at(25))).toBe(25);
  await ui.render(null);
  expect(y(ui.at(75))).toBe(45);
  expect(y(await ui.render(scene(100)))).toBe(45);
  expect(y(ui.at(100))).toBe(65);
  expect(y(ui.at(175))).toBe(100);
});

test('measurements and tile passes preview the same displacement without consuming a reflow', async ({
  onTestFinished,
}) => {
  const raster = new Painter();
  const batch = new RecordingRenderer();
  let measured = 0,
    tile = 0;
  const ui = createMotionHarness({
    presentation: {
      active: new Set(),
      info: { regions: 0, tiles: 0, rasterBytes: 0, copiedTiles: 0, copyCallMs: 0, drawCalls: 0, submittedQuads: 0 },
      prepare(root, nodes, painter, frame) {
        const viewport = nodes.find((n) => n.props.id === 'viewport');
        if (!viewport) return false;
        for (let pass = 0; pass < 2; pass++) {
          const visible = painter.measure(root, frame);
          measured = present(
            visible.find((n) => n.props.label === 'Marker'),
            'visible match',
          ).abs.y;
          batch.begin(160, 200, frame.time);
          raster.paintScrollContent(viewport, { ...frame, batch }, 10, 200);
          batch.end();
          tile = y(batch.frame);
        }
        return true;
      },
      capture() {},
      afterPaint() {},
      setEnabled() {},
      destroy() {},
    },
  });
  onTestFinished(ui.destroy);
  const scene = (top: number) => (
    <View id="viewport" style={{ top: 30, width: 160, height: 200, overflow: 'scroll' }}>
      {box(top, { move: linear })}
    </View>
  );
  await ui.render(scene(20));
  expect([y(await ui.render(scene(120))), measured, tile]).toEqual([50, 50, 10]);
  expect([y(ui.at(50)), measured, tile]).toEqual([100, 100, 60]);
  expect([y(await ui.render(scene(30))), measured, tile]).toEqual([100, 100, 60]);
  expect([y(ui.at(100)), measured, tile]).toEqual([80, 80, 40]);
});

test('live reduced motion settles a running move without resuming stale displacements', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  await ui.render(box(0));
  await ui.render(box(100, { move: linear }));
  expect(y(ui.at(20))).toBe(20);
  ui.root.setReducedMotion(true);
  expect(y(ui.at(30))).toBe(100);
  ui.root.setReducedMotion(false);
  expect(y(ui.at(40))).toBe(100);
});

test('retargeting one coordinate does not restart the other coordinate', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const panel = (left: number, top: number) => (
    <View move={linear} style={{ width: 20, height: 20, left, top, background: '#fff' }} />
  );
  const position = (at: number) => [...nth(commands(ui.at(at), DrawOp.Rect), 0).slice(1, 3)];
  await ui.render(panel(0, 0));
  await ui.render(panel(100, 120));
  expect(position(50)).toEqual([50, 60]);
  await ui.render(panel(0, 120));
  expect(position(100)).toEqual([25, 120]);
  expect(position(150)).toEqual([0, 120]);
  const settled = ui.at(151);
  expect(ui.at(152)).toBe(settled);
});

test('a zero animation scale or zero duration discards any prior movement', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  await ui.render(box(0));
  await ui.render(box(100, { move: linear }));
  expect(y(ui.at(25))).toBe(25);
  expect(y(await ui.render(box(120, { move: 0 })))).toBe(120);
  await ui.render(box(20, { move: linear }));
  expect(y(ui.at(50))).toBe(95);
  ui.root.setMotion({ ...defaultPlatformMotion, animationScale: 0 });
  expect(y(ui.at(75))).toBe(20);
  ui.root.setMotion(defaultPlatformMotion);
  expect(y(ui.at(100))).toBe(20);
});

test('an exiting group keeps its child displacement even if the platform curve changes', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ motion: { ...defaultPlatformMotion, duration: 100, curve: [0, 0, 1, 1] } });
  onTestFinished(ui.destroy);
  const panel = (top: number) => <View exit={fade}>{box(top, { move: { duration: 100, curve: 'platform' } })}</View>;
  await ui.render(panel(0));
  await ui.render(panel(100));
  expect(y(ui.at(25))).toBeCloseTo(25);
  await ui.render(null);
  ui.root.setMotion({ ...defaultPlatformMotion, curve: [0, 1, 0, 1] });
  expect(y(ui.at(75))).toBeCloseTo(25);
});

test('a move cannot turn point or color keyframes into unrelated scalar offsets', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  await ui.render(box(0));
  const move = { type: 'keyframes', duration: 100, frames: [{ offset: 0, value: { x: 12, y: 34 } }] } as const;
  expect(y(await ui.render(box(100, { move })))).toBe(100);
});
