// The page's copy of the compositor's motion. Both evaluate the same closed forms, so given a change and
// its start time they agree on every later position without talking to each other.
import type { AnimationSpec } from '../../../../src/motion/spec.ts';
import { activeDuration, sampleVector } from '../../../../src/motion/sample.ts';

const rate = 0.998;
const rubberBand: AnimationSpec<readonly number[]> = { type: 'spring', response: 350, dampingFraction: 1 };

export interface Path {
  start: number;
  duration: number;
  at(time: number): { value: number; velocity: number };
}
export const rest = (value: number): Path => ({ start: 0, duration: 0, at: () => ({ value, velocity: 0 }) });

function path(
  spec: AnimationSpec<readonly number[]>,
  from: number,
  velocity: number,
  target: number,
  start: number,
): Path {
  return {
    start,
    duration: activeDuration(spec, [from], [target], [velocity]),
    at(time) {
      const sample = sampleVector(spec, [from], [target], Math.max(0, time - start), [velocity]);
      return { value: sample.value[0] ?? target, velocity: sample.velocity[0] ?? 0 };
    },
  };
}
export function springPath(previous: Path, target: number, response: number, dampingFraction: number, now: number) {
  const { value, velocity } = previous.at(now);
  return path({ type: 'spring', response, dampingFraction }, value, velocity, target, now);
}
export function flingPath(previous: Path, velocity: number, limit: number, now: number): Path {
  const from = previous.at(now).value;
  const edge = Math.min(Math.max(from, 0), limit);
  // Already past an end, or leaving from it: there is nothing to coast through, so spring back at once.
  if (from !== edge || (velocity < 0 && from <= 0) || (velocity > 0 && from >= limit))
    return path(rubberBand, from, velocity, edge, now);
  const coast = path({ type: 'decay', rate }, from, velocity, 0, now);
  const end = velocity < 0 ? 0 : limit;
  const left = 1 + ((end - from) * 1000 * Math.log(rate)) / velocity;
  if (velocity === 0 || !(left > 0)) return coast;
  const turn = now + Math.log(left) / Math.log(rate);
  const back = path(rubberBand, end, velocity * left, end, turn);
  return {
    start: now,
    duration: turn - now + back.duration,
    at: (time) => (time < turn ? coast.at(time) : back.at(time)),
  };
}
