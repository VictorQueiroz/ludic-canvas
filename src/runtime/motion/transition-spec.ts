import { defaultMotion } from '../../motion/spec.ts';
import type { AnimationSpec, MotionDefaults, TimingSpec } from '../../motion/spec.ts';
import type { PlatformMotion } from '../types.ts';

export function motionDefaults(motion?: PlatformMotion): MotionDefaults {
  return motion
    ? { duration: motion.duration, curve: motion.curve, spring: motion.spring ?? defaultMotion.spring }
    : defaultMotion;
}

/** The host's animation scale: 1 unless it gives a finite, non-negative one. */
export function animationScale(motion: PlatformMotion): number {
  const scale = motion.animationScale ?? 1;
  return Number.isFinite(scale) && scale >= 0 ? scale : 1;
}

/**
 * How one property animates: milliseconds of the default curve (cubic ease-out), 'platform'
 * for the host's duration and curve, a spec, or a timing spec without its `type`
 * (`{ duration: 'platform' }`). 0 shows the change at once.
 */
export type TransitionSpec = number | 'platform' | AnimationSpec | Omit<TimingSpec, 'type'>;

/** The properties a transition can name. */
export type AnimatableProperty =
  | 'opacity'
  | 'translateX'
  | 'translateY'
  /** Both scales; `scaleX` and `scaleY` override it for their axis. */
  | 'scale'
  | 'scaleX'
  | 'scaleY'
  | 'rotate'
  | 'anchorX'
  | 'anchorY'
  | 'borderRadius'
  | 'background'
  | 'borderColor'
  | 'color'
  | 'tint'
  /** A view's `fill`. */
  | 'fill'
  /** A progress ring's or bar's `value`. */
  | 'progress'
  /** An image's cross-fade to `src2`. */
  | 'mix';

/** A spec for every property, or one per property; a property the map leaves out changes at once. */
export type Transition = TransitionSpec | { readonly [P in AnimatableProperty]?: TransitionSpec };

const fallback: Partial<Record<AnimatableProperty, AnimatableProperty>> = { scaleX: 'scale', scaleY: 'scale' };

const isSpec = (transition: Transition): transition is TransitionSpec =>
  typeof transition !== 'object' || 'type' in transition || 'duration' in transition;

/** The spec a transition gives `property`; undefined when it does not name it. */
export function transitionFor(
  transition: Transition | undefined,
  property: AnimatableProperty,
): TransitionSpec | undefined {
  if (transition === undefined || isSpec(transition)) return transition;
  const map = transition as { readonly [P in AnimatableProperty]?: TransitionSpec };
  const own = map[property];
  if (own !== undefined) return own;
  const wider = fallback[property];
  return wider === undefined ? undefined : map[wider];
}

/** Whether a transition animates anything: 0, and a map of zeros, change everything at once. */
export function transitionAnimates(transition: Transition | undefined): boolean {
  if (transition === undefined) return false;
  if (isSpec(transition)) return transition !== 0;
  return Object.values(transition).some((spec) => spec !== undefined && spec !== 0);
}

export interface SpecContext {
  /** The host's duration, curve and spring, for 'platform'. */
  defaults: MotionDefaults;
  /** The host's animation scale: multiplies every duration; 0 turns animations off. */
  scale: number;
  reducedMotion: boolean;
}

/**
 * The spec a property animates with, ready for the evaluator and the motion compositor, or
 * undefined when the change shows at once. Numbers and 'platform' keep the meaning they have
 * always had (a timing spec); the host's animation scale lengthens every spec; under Reduce
 * Motion a property that `moves` the node (translation, scale, rotation, anchor) jumps unless
 * the spec asks to keep its motion.
 */
export function resolveSpec(
  transition: TransitionSpec | undefined,
  context: SpecContext,
  moves = false,
): AnimationSpec | undefined {
  if (transition === undefined || context.scale === 0) return undefined;
  const { defaults, scale } = context;
  if (typeof transition === 'number')
    return transition > 0 && !(moves && context.reducedMotion)
      ? { type: 'timing', duration: transition * scale }
      : undefined;
  if (transition === 'platform')
    return moves && context.reducedMotion
      ? undefined
      : { type: 'timing', duration: defaults.duration * scale, curve: { cubicBezier: defaults.curve } };
  const spec: AnimationSpec = 'type' in transition ? transition : { ...transition, type: 'timing' };
  if (moves && context.reducedMotion && spec.reducedMotion !== 'keep') return undefined;
  if (spec.type === 'timing' || spec.type === 'keyframes') {
    const duration = spec.duration === 'platform' ? defaults.duration : spec.duration;
    if (!(duration > 0)) return undefined;
  }
  return scale === 1 ? spec : scaled(spec, scale);
}

/** The spec played `scale` times as long: its delay longer and its speed slower. */
export function scaled<V>(spec: AnimationSpec<V>, scale: number): AnimationSpec<V> {
  return {
    ...spec,
    ...(spec.delay === undefined ? {} : { delay: spec.delay * scale }),
    speed: (spec.speed ?? 1) / scale,
  };
}

// Freeze platform values before delegating to an evaluator with its own preferences.
export function withDefaults<V>(spec: AnimationSpec<V>, defaults: MotionDefaults): AnimationSpec<V> {
  const curve = { cubicBezier: [...defaults.curve] as const };
  if (spec.type === 'timing')
    return {
      ...spec,
      duration: spec.duration === 'platform' ? defaults.duration : spec.duration,
      ...(spec.curve === 'platform' ? { curve } : {}),
    };
  else if (spec.type === 'spring' && !('mass' in spec))
    return {
      ...spec,
      response: spec.response ?? defaults.spring.response,
      dampingFraction: spec.dampingFraction ?? defaults.spring.dampingFraction,
    };
  else if (spec.type === 'keyframes')
    return {
      ...spec,
      frames: spec.frames.map((frame) => (frame.curve === 'platform' ? { ...frame, curve } : frame)),
    };
  else return spec;
}
