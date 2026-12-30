import { expect, test } from 'vitest';
import { sculpture } from '../docs/study.ts';

test('every blade follows the shortest turn and finishes on an equivalent orbit pose', () => {
  const { timeline } = sculpture();
  expect(timeline.tracks).toHaveLength(256);
  for (const { from, to, spec } of timeline.tracks) {
    const { rotation, ...position } = from;
    expect(to).toMatchObject(position);
    expect(Math.sin(to.rotation - rotation)).toBeCloseTo(0);
    for (const [i, frame] of spec.frames.entries()) {
      const previous = spec.frames[i - 1];
      if (previous) expect(Math.abs(frame.value.rotation - previous.value.rotation)).toBeLessThanOrEqual(Math.PI / 2);
    }
  }
});
