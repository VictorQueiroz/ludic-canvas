export type {
  AnimationSpec,
  Color,
  Curve,
  DecaySpec,
  Keyframe,
  KeyframesSpec,
  Modifiers,
  MotionDefaults,
  MotionValue,
  PerceptualSpringSpec,
  PhysicalSpringSpec,
  Point,
  Sample,
  TimingSpec,
  Transform,
} from './spec.ts';
export { defaultMotion } from './spec.ts';
export { cubicBezier, easeOut, easing, linear, steps, type Easing } from './curves.ts';
export { oscillator, settleTime, springParameters, type SpringParameters } from './spring.ts';
export { fromVector, kindOf, settleThresholds, toVector, type ValueKind } from './values.ts';
export { activeDuration, sample, sampleVector, type VectorSample, type VectorSpec } from './sample.ts';
export {
  resolveTimeline,
  sampleTimeline,
  Timelines,
  type ResolvedTimeline,
  type ResolvedTrack,
  type TimelineCommand,
  type TimelineDescription,
  type TimelineEvent,
  type TimelinePosition,
  type TimelineProperty,
  type TimelineTrack,
} from './timeline.ts';
export { spring, timing } from './builders.ts';
export {
  evaluateExpression,
  type ClampStep,
  type ExpressionStep,
  type InterpolateStep,
  type LinearStep,
} from './expression.ts';
export {
  AnimatedNode,
  AnimatedValue,
  DerivedValue,
  AnimationInterrupted,
  type AnimationResult,
} from '../runtime/motion/animated-value.ts';
export {
  AnimatedValueSystem,
  type AnimatedValueCommand,
  type AnimatedValueEvent,
  type AnimatedValueBinding,
  type AnimatedChannel,
} from '../runtime/motion/values.ts';
export { VelocityTracker } from '../runtime/motion/velocity-tracker.ts';
export { PanGlide } from './pan-glide.ts';
