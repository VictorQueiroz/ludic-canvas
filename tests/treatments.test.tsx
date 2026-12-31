import { createRef } from 'react';
import { test, vi, expect } from 'vitest';
import assert from 'node:assert/strict';
import {
  View,
  DrawOp,
  animate,
  useTimeline,
  type NodeHandle,
  type TimelineHandle,
  type EdgeEnd,
  type ViewStyle,
  type RenderContext,
} from '../src/core.ts';
import { resolveTreatments } from '../src/runtime/treatments.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';

const flare = (radius: number): EdgeEnd => ({ shape: 'flare', radius });

test('edge ends follow increasing layout coordinates, and a zero flare leaves the corner intact', () => {
  const resolve = (edges: ViewStyle['edges']) =>
    present(
      resolveTreatments({ edges, corners: { topLeft: { shape: 'scoop', radius: 4 } } }, 8, 20, 3, 1),
      'resolveTreatments()',
    );
  assert.deepEqual(resolve({ top: { start: flare(99), end: flare(8) } }).overhang, {
    left: 10,
    right: 8,
    top: 0,
    bottom: 0,
  });
  assert.deepEqual(resolve({ left: { start: flare(3), end: flare(99) } }).overhang, {
    left: 0,
    right: 0,
    top: 3,
    bottom: 4,
  });
  assert.deepEqual(resolve({ top: { start: flare(0) } }).radii, [4, 3, 3, 3]);
  assert.equal(resolve({ top: { start: flare(0) } }).flags, (1 << 12) | 1);
  assert.deepEqual(resolve({ top: { start: flare(6) }, left: { start: flare(2) } }).radii, [6, 3, 3, 3]);
  const joined = resolveTreatments(
    { edges: { bottom: { start: flare(4), border: false } }, borderColor: '#fff', borderWidth: 2 },
    8,
    20,
    0,
    2,
  );
  assert.deepEqual(joined?.overhang, { left: 8, right: 0, top: 0, bottom: 4 });
  assert.equal(resolveTreatments({ borderRadius: 3 }, 8, 20, 3, 1), undefined);
});

test('invalid flares do not replace a real corner and radii stay in their quadrant', () => {
  const shape = present(
    resolveTreatments(
      {
        corners: { topLeft: { shape: 'scoop', radius: 40 }, topRight: { shape: 'round', radius: -1 } },
        edges: { top: { start: flare(Infinity) }, left: { end: flare(20) } },
      },
      8,
      10,
      2,
      2,
    ),
    'resolveTreatments()',
  );
  expect(shape.radii).toEqual([4, 0, 4, 2]);
  expect(shape.flags & 3).toBe(1);
});

const tab: ViewStyle = {
  width: 120,
  height: 50,
  background: '#000000',
  borderColor: '#ffffff',
  corners: { topLeft: { shape: 'round', radius: 12 }, topRight: { shape: 'round', radius: 12 } },
  edges: { bottom: { start: flare(16), end: flare(24), border: false } },
};
const panel: ViewStyle = {
  width: 138,
  height: 88,
  borderColor: '#ffffff',
  background: ['#000000', '#ffffff'],
  borderRadius: 16,
  edges: { right: { start: flare(20), end: flare(12), border: false } },
};
const scene = (
  <View>
    <View style={tab} />
    <View style={panel} />
  </View>
);

test.each([1, 1.25, 2])('fills, gradients and borders share one scaled surface at %s', async (scale) => {
  const ui = createMotionHarness({ scale });
  const surface = vi.fn<NonNullable<RenderContext['surface']>>();
  Object.assign(ui.renderer, { surface });
  try {
    await ui.render(scene);
    const calls = surface.mock.calls;
    expect(calls.map((c) => c[7])).toEqual([0, scale, 0, scale]);
    expect(nth(calls, 0)[6]).toBe(nth(calls, 1)[6]);
    expect(nth(calls, 2)[6]).toBe(nth(calls, 3)[6]);
    expect(nth(calls, 0)[6]).toMatchObject({
      flags: (1 << 12) | (1 << 10) | (2 << 4) | (2 << 6),
      radii: [12 * scale, 12 * scale, 16 * scale, 24 * scale],
    });
    expect(nth(calls, 2)[6]).toMatchObject({
      flags: (1 << 12) | (1 << 9) | (3 << 2) | (3 << 6),
      radii: [16 * scale, 20 * scale, 16 * scale, 12 * scale],
    });
    expect(nth(calls, 2)[4]).not.toEqual(nth(calls, 2)[5]);
  } finally {
    ui.destroy();
  }
});

test('renderers without treatment support keep their ordinary rounded commands', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ scale: 2 });
  onTestFinished(ui.destroy);
  const frame = await ui.render(scene);
  expect(commands(frame, DrawOp.Rect).map((c) => c[9])).toEqual([0]);
  expect(commands(frame, DrawOp.Gradient).map((c) => c[13])).toEqual([32]);
  expect(commands(frame, DrawOp.Ring).map((c) => [c[9], c[10]])).toEqual([
    [0, 2],
    [32, 2],
  ]);
});

test('treated surfaces use the timeline background rather than the static paint target', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const surface = vi.fn<NonNullable<RenderContext['surface']>>();
  Object.assign(ui.renderer, { surface });
  const panel = createRef<NodeHandle>();
  let handle!: TimelineHandle;
  function Panel() {
    handle = useTimeline(
      () => animate(panel, { background: '#00ff00' }, { type: 'timing', duration: 100, curve: 'linear' }),
      [],
    );
    return <View ref={panel} style={tab} />;
  }
  await ui.render(<Panel />);
  handle.play();
  ui.at(10);
  surface.mockClear();
  ui.at(110);
  const fill = present(
    surface.mock.calls.find((c) => c[7] === 0),
    'calls match',
  );
  expect(fill[4]).toEqual([0, 1, 0, 1]);
  expect(fill[5]).toEqual(fill[4]);
});
