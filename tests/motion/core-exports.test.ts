import { expect, test } from 'vitest';
import * as core from '../../src/core.ts';
import * as native from '../../src/native.ts';
import * as motion from '../../src/motion/index.ts';

test('portable and native entry points share the motion implementation', () => {
  for (const entry of [core, native]) {
    expect(entry.AnimatedValue).toBe(motion.AnimatedValue);
    expect(entry.AnimationInterrupted).toBe(motion.AnimationInterrupted);
    expect(entry.spring).toBe(motion.spring);
    expect(entry.PanGlide).toBe(motion.PanGlide);
    const spec: core.TimingSpec = entry.timing(100, 'linear');
    const result: native.Sample<number> = entry.sample(spec, 0, 1, 50);
    expect(result.value).toBe(0.5);
  }
});

test('a public velocity tracker accepts logical positions and millisecond timestamps', () => {
  const tracker: native.VelocityTracker = new core.VelocityTracker();
  expect(tracker).toBeInstanceOf(motion.VelocityTracker);
  tracker.addPosition(0, 3, 8);
  tracker.addPosition(10, 4, 6);
  expect(tracker.velocity().x).toBeCloseTo(100, 9);
  expect(tracker.velocity().y).toBeCloseTo(-200, 9);
  tracker.reset();
  expect(tracker.velocity()).toEqual({ x: 0, y: 0 });
});
