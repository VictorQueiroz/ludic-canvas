/** A 2D point in logical points. */
export interface Point {
  x: number;
  y: number;
}

/** Premultiplied RGBA, channels 0..1. */
export type Color = readonly [r: number, g: number, b: number, a: number];

/** Translation, scale and rotation (radians), interpolated separately. */
export interface Transform {
  translateX: number;
  translateY: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
}

export type MotionValue = number | Point | Color | Transform;

/** A timing curve over progress 0..1. */
export type Curve =
  | 'linear'
  /** The host's curve, from the motion preferences. */
  | 'platform'
  | { cubicBezier: readonly [x1: number, y1: number, x2: number, y2: number] }
  /** CSS steps(); `jump` is 'end' by default. */
  | { steps: number; jump?: 'start' | 'end' };

export interface Modifiers {
  /** Milliseconds before the first run starts. */
  delay?: number;
  /** Runs after the first one; 0 by default. */
  repeat?: number | 'forever';
  /** Every other run plays backwards. */
  autoreverse?: boolean;
  /** Time scale: 2 plays twice as fast. */
  speed?: number;
  /** How Reduce Motion treats this animation. */
  reducedMotion?: 'crossfade' | 'instant' | 'keep';
}

/** A fixed duration along a curve; cubic ease-out when no curve is given. */
export interface TimingSpec extends Modifiers {
  type: 'timing';
  duration: number | 'platform';
  curve?: Curve;
  /** Match the incoming velocity when this timing curve retargets a running animation. */
  additive?: boolean;
}

/** A perceptual spring; without parameters, the platform's spring. */
export interface PerceptualSpringSpec extends Modifiers {
  type: 'spring';
  /** Milliseconds for one undamped oscillation. */
  response?: number;
  /** 0 oscillates forever, 1 is critically damped, above 1 overdamped. */
  dampingFraction?: number;
}

/** A physical spring. */
export interface PhysicalSpringSpec extends Modifiers {
  type: 'spring';
  mass: number;
  stiffness: number;
  damping: number;
}

export interface Keyframe<V = MotionValue> {
  /** 0..1 of the duration. */
  offset: number;
  value: V;
  /** Shapes the segment that starts at this frame; linear by default. */
  curve?: Curve;
}

export interface KeyframesSpec<V = MotionValue> extends Modifiers {
  type: 'keyframes';
  duration: number;
  frames: readonly Keyframe<V>[];
}

/** Starts at the initial velocity and slows by `rate` per millisecond; ignores the target. */
export interface DecaySpec extends Modifiers {
  type: 'decay';
  /** 0.998 by default; 0.99 is fast. */
  rate?: number;
}

export type AnimationSpec<V = MotionValue> =
  TimingSpec | PerceptualSpringSpec | PhysicalSpringSpec | KeyframesSpec<V> | DecaySpec;

export interface Sample<V = MotionValue> {
  value: V;
  /** Units per second. */
  velocity: V;
  settled: boolean;
}

/** The platform values 'platform' and a parameterless spring read. */
export interface MotionDefaults {
  duration: number;
  curve: readonly [number, number, number, number];
  spring: { response: number; dampingFraction: number };
}

export const defaultMotion: MotionDefaults = {
  duration: 250,
  curve: [0.25, 0.1, 0.25, 1],
  spring: { response: 500, dampingFraction: 1 },
};

export const carriesVelocity = <V>(spec: AnimationSpec<V>) =>
  spec.type === 'spring' || spec.type === 'decay' || (spec.type === 'timing' && spec.additive === true);
