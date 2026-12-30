import { sampleVector, type VectorSpec } from '../../motion/sample.ts';
import { carriesVelocity, type AnimationSpec, type MotionDefaults } from '../../motion/spec.ts';
import { toVector } from '../../motion/values.ts';

export interface Tween {
  /** Initial value while running; retained presentation after settling. */
  from: number[];
  /** The target: the model value. */
  to: number[];
  /** Milliseconds, on the frame clock. */
  start: number;
  /** Undefined once the channel has settled. */
  spec?: VectorSpec;
  /** Presence recovery always releases to the model, even for an autoreversing clock. */
  settleOnTarget?: boolean;
  /** The velocity it started with (units per second), for springs and decay. */
  velocity?: number[];
}

/** A channel showing `target`. */
export const settledTween = (target: number[], now: number): Tween => ({ from: target, to: target, start: now });

const vectorSpec = (spec: AnimationSpec): VectorSpec =>
  spec.type === 'keyframes'
    ? { ...spec, frames: spec.frames.map((frame) => ({ ...frame, value: toVector(frame.value) })) }
    : spec;

export interface ChannelSample {
  value: number[];
  velocity: number[];
  running: boolean;
}

/** The channel at `now`. A tween that settles forgets its spec, so later reads are free. */
export function sampleTween(tween: Tween, now: number, defaults: MotionDefaults): ChannelSample {
  if (!tween.spec) return { value: tween.from, velocity: tween.from.map(() => 0), running: false };
  // Subtracting the origin here can round exact step and repeat boundaries down.
  const sample = sampleVector(tween.spec, tween.from, tween.to, Math.max(tween.start, now), tween.velocity, {
    start: tween.start,
    defaults,
  });
  if (!sample.settled) return { value: sample.value, velocity: sample.velocity, running: true };
  tween.spec = undefined;
  tween.velocity = undefined;
  tween.from = tween.settleOnTarget ? tween.to : sample.value;
  return { value: tween.from, velocity: tween.from.map(() => 0), running: false };
}

/** Whether the channel still moves at `now`. */
export const tweenRunning = (tween: Tween | undefined, now: number, defaults: MotionDefaults) =>
  tween?.spec !== undefined && sampleTween(tween, now, defaults).running;

/**
 * The channel after its target changes at `now`: animated with `spec` from what it shows, or
 * showing `target` at once without one.
 */
export function retarget(
  tween: Tween,
  target: number[],
  spec: AnimationSpec | undefined,
  now: number,
  defaults: MotionDefaults,
): Tween {
  if (!spec) return settledTween(target, now);
  const vector = vectorSpec(spec);
  // A single transition may be shared by both scalar and RGBA properties.
  if (vector.type === 'keyframes' && vector.frames.some((frame) => frame.value.length !== target.length))
    return settledTween(target, now);
  const current = sampleTween(tween, now, defaults);
  return {
    from: current.value,
    to: target,
    start: now,
    spec: vector,
    ...(carriesVelocity(spec) && current.running ? { velocity: current.velocity } : {}),
  };
}

/**
 * The channel after what it shows jumps by `by` at `now` while its target stays: animated with
 * `spec` back to the target from the shifted value, keeping a spring's velocity, as a layout move
 * starts its translation at the old place.
 */
export function displace(
  tween: Tween,
  by: readonly number[],
  spec: AnimationSpec,
  now: number,
  defaults: MotionDefaults,
): Tween {
  const current = sampleTween(tween, now, defaults);
  return {
    from: current.value.map((value, index) => value + (by[index] ?? 0)),
    to: tween.to,
    start: now,
    spec: vectorSpec(spec),
    ...(carriesVelocity(spec) && current.running ? { velocity: current.velocity } : {}),
  };
}
