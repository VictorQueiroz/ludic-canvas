import type { AnimationSpec } from '../../motion/spec.ts';

// The painter clamps scale at zero; raw host axes would reflect the content.
export function nonnegativeScale(from: unknown, to: unknown, spec: AnimationSpec) {
  if (typeof from !== 'number' || from < 0 || typeof to !== 'number' || to < 0 || spec.type !== 'timing') return false;
  // Additive timing can overshoot the curve through carried velocity.
  if (spec.additive) return false;
  const curve = spec.curve;
  if (!curve || curve === 'linear') return true;
  if (curve === 'platform') return false;
  if ('steps' in curve) return true;
  const [, a, , b] = curve.cubicBezier;
  return a >= 0 && a <= 1 && b >= 0 && b <= 1;
}
