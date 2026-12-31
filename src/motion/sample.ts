import { easing, linear, stepProgress, type Easing } from './curves.ts';
import {
  defaultMotion,
  type AnimationSpec,
  type Curve,
  type MotionDefaults,
  type MotionValue,
  type Sample,
} from './spec.ts';
import { oscillator, settleTime, springParameters } from './spring.ts';
import { fromVector, kindOf, settleThresholds, toVector, velocityThreshold } from './values.ts';

export interface VectorSample {
  value: number[];
  /** Units per second. */
  velocity: number[];
  settled: boolean;
}

/** The spec with keyframe values as component vectors. */
export type VectorSpec = AnimationSpec<readonly number[]>;

// A component missing from a malformed vector stays not-a-number, as in ordinary arithmetic.
const component = (vector: readonly number[], i: number) => vector[i] ?? NaN;
const zeros = (n: number) => new Array<number>(n).fill(0);
const DEFAULT_DECAY_RATE = 0.998;

/** Has the sample reached this local millisecond position on the unrounded input clock? */
type Reached = (position: number) => boolean;

function easeAt(
  easing: Easing,
  curve: Curve | undefined,
  progress: number,
  reached: Reached | undefined,
  start: number,
  end: number,
) {
  if (!reached || typeof curve !== 'object' || !('steps' in curve)) return easing.at(progress);
  return stepProgress(curve.steps, curve.jump, (step, count) =>
    reached(step === count ? end : start + ((end - start) * step) / count),
  );
}

interface Run {
  /** Milliseconds of one run: Infinity for a spring that never settles. */
  length: number;
  /** The value one run ends at. */
  end: number[];
  at(t: number, reached?: Reached): { value: number[]; velocity: number[] };
}

function run(
  spec: VectorSpec,
  from: readonly number[],
  to: readonly number[],
  initialVelocity: readonly number[],
  thresholds: readonly number[],
  defaults: MotionDefaults,
): Run {
  // Convert real-time velocity to the local clock shared by sampling and duration.
  const speed = spec.speed ?? 1;
  const v0 =
    speed > 0 && speed !== 1 && (spec.type === 'spring' || spec.type === 'decay')
      ? initialVelocity.map((v) => v / speed)
      : initialVelocity;
  const n = from.length;
  const localVelocityLimit = (i: number) => velocityThreshold(component(thresholds, i)) / (speed > 0 ? speed : 1);
  switch (spec.type) {
    case 'timing': {
      const duration = spec.duration === 'platform' ? defaults.duration : spec.duration;
      const curve = easing(spec.curve, defaults);
      return {
        length: Math.max(0, duration),
        end: [...to],
        at: (t, reached) => {
          if (!(duration > 0)) return { value: [...to], velocity: zeros(n) };
          const p = Math.min(1, Math.max(0, t / duration));
          const eased = easeAt(curve, spec.curve, p, reached, 0, duration);
          const slope = (curve.slope(p) / duration) * 1000;
          return {
            value: from.map((f, i) => f + (component(to, i) - f) * eased),
            velocity: from.map((f, i) => (component(to, i) - f) * slope),
          };
        },
      };
    }
    case 'keyframes': {
      const frames = [...spec.frames].sort((a, b) => a.offset - b.offset);
      const first = frames[0];
      if (!first || first.offset > 0) frames.unshift({ offset: 0, value: from });
      let last = frames.at(-1);
      if (!last || last.offset < 1) frames.push((last = { offset: 1, value: to }));
      const duration = spec.duration;
      return {
        length: Math.max(0, duration),
        end: [...last.value],
        at: (t, reached) => {
          const p = duration > 0 ? Math.min(1, Math.max(0, t / duration)) : 1;
          let [a, b] = frames;
          for (let i = 2; b && i < frames.length; i++) {
            if (!(reached ? reached(b.offset * duration) : p >= b.offset)) break;
            a = b;
            b = frames[i];
          }
          if (!a || !b) throw new Error('Invalid keyframe offsets');
          const target = b.value;
          const span = b.offset - a.offset;
          const q = span > 0 ? Math.min(1, Math.max(0, (p - a.offset) / span)) : 1;
          const curve = easing(a.curve, defaults, linear);
          const eased = easeAt(curve, a.curve, q, reached, a.offset * duration, b.offset * duration);
          const slope = span > 0 && duration > 0 ? (curve.slope(q) / (span * duration)) * 1000 : 0;
          return {
            value: a.value.map((f, k) => f + (component(target, k) - f) * eased),
            velocity: a.value.map((f, k) => (component(target, k) - f) * slope),
          };
        },
      };
    }
    case 'spring': {
      const motion = oscillator(springParameters(spec, defaults));
      const x0 = from.map((f, i) => f - component(to, i));
      const seconds = settleTime(
        x0.flatMap((x, i) => {
          const bound = motion.bound(x, component(v0, i));
          return [
            { terms: bound.displacement, threshold: component(thresholds, i) },
            { terms: bound.velocity, threshold: localVelocityLimit(i) },
          ];
        }),
      );
      return {
        length: seconds * 1000,
        end: [...to],
        at: (t) => {
          const value: number[] = [];
          const velocity: number[] = [];
          x0.forEach((x, i) => {
            const [d, v] = motion.at(x, component(v0, i), t / 1000);
            value.push(component(to, i) + d);
            velocity.push(v);
          });
          return { value, velocity };
        },
      };
    }
    case 'decay': {
      const rate = Math.min(0.999999, Math.max(1e-6, spec.rate ?? DEFAULT_DECAY_RATE));
      const log = Math.log(rate);
      // Remaining displacement equals |velocity| / (-1000 * log(rate)).
      const length = Math.max(
        0,
        ...v0.map((v, i) => {
          const threshold = Math.min(localVelocityLimit(i), -1000 * log * component(thresholds, i));
          return Math.abs(v) < threshold ? 0 : Math.log(threshold / Math.abs(v)) / log;
        }),
      );
      return {
        length,
        end: from.map((f, i) => f - component(v0, i) / 1000 / log),
        at: (t) => {
          const factor = Math.pow(rate, t);
          return {
            value: from.map((f, i) => f + ((component(v0, i) / 1000) * (factor - 1)) / log),
            velocity: v0.map((v) => v * factor),
          };
        },
      };
    }
  }
}

/**
 * Samples a spec between component vectors `from` and `to`, `elapsed` milliseconds after it
 * started, with the velocity (units per second) the value had when it started.
 */
export function sampleVector(
  spec: VectorSpec,
  from: readonly number[],
  to: readonly number[],
  elapsed: number,
  initialVelocity?: readonly number[],
  options: { thresholds?: readonly number[]; defaults?: MotionDefaults; start?: number } = {},
): VectorSample {
  const n = from.length;
  const v0 = initialVelocity ?? zeros(n);
  const thresholds = options.thresholds ?? new Array<number>(n).fill(0.001);
  const speed = spec.speed ?? 1;
  // Keep the original clock until each boundary has been placed on it.
  // Subtracting a fractional offset first can lose a repeat at a paused seek.
  const start = options.start ?? 0;
  const t = (elapsed - (start + (spec.delay ?? 0))) * speed;
  if (t < 0) return { value: [...from], velocity: zeros(n), settled: false };
  const motion = run(spec, from, to, v0, thresholds, options.defaults ?? defaultMotion);
  const runs = spec.repeat === 'forever' ? Infinity : 1 + Math.max(0, Math.floor(spec.repeat ?? 0));
  const reversedAt = (index: number) => spec.autoreverse === true && index % 2 === 1;
  const finish = (): VectorSample => ({
    value: runs !== Infinity && reversedAt(runs - 1) ? motion.at(0).value : motion.end,
    velocity: zeros(n),
    settled: true,
  });
  if (motion.length === Infinity) {
    const { value, velocity } = motion.at(t);
    return { value, velocity: velocity.map((v) => v * speed), settled: false };
  }
  if (!(motion.length > 0)) return runs === Infinity ? { ...finish(), settled: false } : finish();
  // Multiplying back by speed can round an exact run boundary into its
  // neighbour. Compare on the same elapsed clock as activeDuration instead.
  const boundary = (run: number, offset = 0) => {
    // The final step and the next run must share one boundary, even when
    // run * length + length rounds differently from (run + 1) * length.
    const position = offset === motion.length ? (run + 1) * motion.length : run * motion.length + offset;
    return start + ((spec.delay ?? 0) + position / speed);
  };
  if (speed > 0 && runs !== Infinity && elapsed >= boundary(runs)) return finish();
  let index = Math.floor(t / motion.length);
  if (speed > 0) {
    if (index > 0 && elapsed < boundary(index)) --index;
    else if (elapsed >= boundary(index + 1)) ++index;
  }
  if (index >= runs) return finish();
  const local = speed > 0 ? Math.min(motion.length, (elapsed - boundary(index)) * speed) : 0;
  const reversed = reversedAt(index);
  // A seek at an exact step or keyframe can round to the opposite side when
  // subtracting the run origin. Map the edge back to the timeline, including
  // delay and speed, and retain equality in both playback directions.
  const reached = (position: number) =>
    reversed ? elapsed <= boundary(index, motion.length - position) : elapsed >= boundary(index, position);
  const { value, velocity } = motion.at(reversed ? motion.length - local : local, speed > 0 ? reached : undefined);
  const scaled = velocity.map((v) => (reversed ? -v : v) * speed);
  // Add a cubic Hermite tangent for the incoming velocity.
  if (index === 0 && spec.type === 'timing' && spec.additive && initialVelocity && speed > 0) {
    const p = local / motion.length;
    const seconds = motion.length / speed / 1000;
    const start = motion.at(0);
    for (let i = 0; i < n; ++i) {
      const delta = component(initialVelocity, i) - component(start.velocity, i) * speed;
      value[i] = component(value, i) + delta * seconds * p * (1 - p) * (1 - p);
      scaled[i] = component(scaled, i) + delta * (1 - p) * (1 - 3 * p);
    }
  }
  return { value, velocity: scaled, settled: false };
}

/**
 * How long a spec runs from its start, delay, repeats and speed included, until it rests: a
 * spring until it settles, in closed form. Infinity for one that never rests (a spring without
 * damping, `repeat: 'forever'`, or no speed). Sampling at or after it gives the settled value.
 */
export function activeDuration(
  spec: VectorSpec,
  from: readonly number[],
  to: readonly number[],
  initialVelocity?: readonly number[],
  options: { thresholds?: readonly number[]; defaults?: MotionDefaults; start?: number } = {},
): number {
  const n = from.length;
  const v0 = initialVelocity ?? zeros(n);
  const thresholds = options.thresholds ?? new Array<number>(n).fill(0.001);
  const { length } = run(spec, from, to, v0, thresholds, options.defaults ?? defaultMotion);
  const delay = spec.delay ?? 0;
  const speed = spec.speed ?? 1;
  const forever = spec.repeat === 'forever';
  if (!(length > 0)) return forever ? Infinity : delay;
  if (forever || length === Infinity || !(speed > 0)) return Infinity;
  return delay + ((1 + Math.max(0, Math.floor(Number(spec.repeat ?? 0)))) * length) / speed;
}

/** Samples a spec between two values of the same type. */
export function sample<V extends MotionValue>(
  spec: AnimationSpec<V>,
  from: V,
  to: V,
  elapsed: number,
  initialVelocity?: V,
  defaults: MotionDefaults = defaultMotion,
): Sample<V> {
  return sampleOnClock(spec, from, to, elapsed, 0, initialVelocity, defaults);
}

/** Sample without rounding a timeline position to track-relative time. */
export function sampleOnClock<V extends MotionValue>(
  spec: AnimationSpec<V>,
  from: V,
  to: V,
  time: number,
  start: number,
  initialVelocity: V | undefined,
  defaults: MotionDefaults,
): Sample<V> {
  const kind = kindOf(from);
  const vectorSpec: VectorSpec =
    spec.type === 'keyframes'
      ? { ...spec, frames: spec.frames.map((frame) => ({ ...frame, value: toVector(frame.value) })) }
      : spec;
  const result = sampleVector(
    vectorSpec,
    toVector(from),
    toVector(to),
    time,
    initialVelocity === undefined ? undefined : toVector(initialVelocity),
    { thresholds: settleThresholds(kind), defaults, start },
  );
  return {
    value: fromVector(kind, result.value) as V,
    velocity: fromVector(kind, result.velocity) as V,
    settled: result.settled,
  };
}
