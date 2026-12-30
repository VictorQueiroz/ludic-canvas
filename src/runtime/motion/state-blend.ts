import type { TimingSpec } from '../../motion/spec.ts';

export type StateBlend = 'hover' | 'press' | 'focus';

// Approximate 1 − exp(−rate·seconds) up to its 1/500 remaining distance.
// The finite endpoint lets retained frames stop exactly on the model value.
export function blendSpec(property: StateBlend, scale: number): TimingSpec {
  const rate = property === 'press' ? 22 : 14;
  return {
    type: 'timing',
    duration: (Math.log(500) / rate) * 1000 * scale,
    curve: { cubicBezier: [0.1375, 0.8379, 0.2625, 1] },
  };
}
