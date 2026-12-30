import type { Curve, PerceptualSpringSpec, PhysicalSpringSpec, TimingSpec } from './spec.ts';

/** Configure response and damping fraction, or mass, stiffness and damping. */
export function spring(
  parameters?: Omit<PerceptualSpringSpec, 'type'> | Omit<PhysicalSpringSpec, 'type'>,
): PerceptualSpringSpec | PhysicalSpringSpec {
  return { type: 'spring', ...parameters };
}

/** A fixed duration along a curve: the platform's duration and cubic ease-out by default. */
export function timing(
  duration: number | 'platform' = 'platform',
  curve?: Curve,
  modifiers?: Omit<TimingSpec, 'type' | 'duration' | 'curve'>,
): TimingSpec {
  return { type: 'timing', duration, ...(curve === undefined ? {} : { curve }), ...modifiers };
}
