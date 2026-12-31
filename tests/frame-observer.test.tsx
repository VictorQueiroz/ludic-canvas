import { expect, test } from 'vitest';
import { createScrollHandle, profileRegion, View, type FrameMetrics } from '../src/core.ts';
import { createMotionHarness } from './support/motion-harness.ts';
import { exactly } from './support/narrow.ts';

test('React samples are opt-in per root and reset after each reported frame', async ({ onTestFinished }) => {
  const plain: FrameMetrics[] = [];
  const measured: FrameMetrics[] = [];
  const ordinary = createMotionHarness({ observer: { frame: (frame) => plain.push(frame) } });
  const profiled = createMotionHarness({ observer: { react: true, frame: (frame) => measured.push(frame) } });
  onTestFinished(ordinary.destroy);
  onTestFinished(profiled.destroy);
  const card = (width: number) => profileRegion('card', <View style={{ width, height: 40 }} />);

  await profiled.render(card(50));
  await ordinary.render(card(80));
  profiled.advance(10);
  await profiled.render(card(70));
  ordinary.advance(10);

  expect(plain.map((frame) => frame.update)).toEqual([1, 2]);
  for (const frame of plain) expect(frame).not.toHaveProperty('react');
  expect(measured.map((frame) => frame.update)).toEqual([1, 2, 3]);
  const [mount, idle, update] = measured.map((frame) => frame.react);
  expect(idle).toEqual({ ms: 0, commits: 0, renders: [] });
  for (const [work, phase] of [
    [mount, 'mount'],
    [update, 'update'],
  ] as const) {
    expect(work?.commits).toBe(1);
    expect(work?.renders.map(([id, action]) => [id, action])).toEqual([
      ['card', phase],
      ['interface', phase],
    ]);
    // Region timings are inclusive. The frame total counts only the root.
    expect(work?.ms).toBe(work?.renders[1]?.[2]);
  }
});

test('every scroll region keeps its frame identity and offset when labels change', async ({ onTestFinished }) => {
  const frames: FrameMetrics[] = [];
  const ui = createMotionHarness({ observer: { frame: (frame) => frames.push(frame) } });
  onTestFinished(ui.destroy);
  const left = createScrollHandle();
  const right = createScrollHandle();
  const panels = (label?: string) => (
    <>
      {label && (
        <View label={label} scrollHandle={left} style={{ overflow: 'scroll', width: 120, height: 80 }}>
          <View style={{ height: 400 }} />
        </View>
      )}
      <View label="Items" scrollHandle={right} style={{ overflow: 'scroll', left: 180, width: 120, height: 80 }}>
        <View style={{ height: 300 }} />
      </View>
    </>
  );
  await ui.render(panels('Items'));
  left.scrollTo(32);
  right.scrollTo(47);
  ui.advance(10);
  await ui.render(panels('Overview'));

  await ui.render(panels());
  const [first, scrolled, renamed, removed] = exactly(frames, 4);
  const [a, b] = exactly([...first.regions], 2);
  expect(a.id).not.toBe(b.id);
  expect(a.handle).toBe(left);
  expect(b.handle).toBe(right);
  expect(first.regions.map(({ label, offset }) => [label, offset])).toEqual([
    ['Items', 0],
    ['Items', 0],
  ]);
  expect(scrolled.regions).toEqual([
    { ...a, offset: 32 },
    { ...b, offset: 47 },
  ]);
  expect(renamed.regions).toEqual([
    { ...a, label: 'Overview', offset: 32 },
    { ...b, offset: 47 },
  ]);
  expect(removed.regions).toEqual([{ ...b, offset: 47 }]);
});
