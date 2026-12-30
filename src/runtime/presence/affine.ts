import type { LayerTransform } from '../../platform/layer-geometry.ts';

type Axes = readonly [a: number, b: number, c: number, d: number];
export const identity: Axes = [1, 0, 0, 1];
export function compose([a, b, c, d]: Axes | LayerTransform, [e, f, g, h]: Axes): Axes {
  return [a * e + c * f, b * e + d * f, a * g + c * h, b * g + d * h];
}

interface Step {
  rotation: number;
  scaleX: number;
  scaleY: number;
}
export interface Correction {
  axes: Axes;
  steps: Step[];
}

/** The origin already accounts for translation and uniform scale. Retain
 * the remaining linear map, including shear from nested rotated stretches.
 * A v2 layer supports rotate-after-scale; two such layers suffice for any
 * orientation-preserving map, independent of the depth of the old tree. */
export function correction(departed: Axes, [p, q, r, s]: Axes, uniform: number): Correction | undefined {
  if (!(uniform > 0)) return;
  const divisor = (p * s - q * r) * uniform;
  if (!(divisor > 0) || !Number.isFinite(divisor)) return;
  const [a, b, c, d] = compose([s / divisor, -q / divisor, -r / divisor, p / divisor], departed);
  if (Math.max(Math.abs(a - 1), Math.abs(d - 1), Math.abs(b), Math.abs(c)) < 1e-12) return;
  const axes: Axes = [a, b, c, d];
  const sx = Math.hypot(a, b),
    sy = Math.hypot(c, d);
  // The host encodes layers as finite float32 commands. Leave unrepresentable
  // corrections on the existing uniform-scale fallback.
  if (!Number.isFinite(Math.fround(Math.hypot(sx, sy)))) return;
  if (Math.abs(a * c + b * d) <= 1e-12 * sx * sy)
    return { axes, steps: [{ rotation: Math.atan2(b, a), scaleX: sx, scaleY: sy }] };

  // For R(u) diag(x,y) R(v), (a+d,b-c) has angle u+v and length
  // x+y, while (a-d,b+c) has angle u-v and length x-y. Normalization
  // makes x*y=1, avoiding cancellation when solving for the smaller axis.
  const sum = Math.atan2(b - c, a + d);
  const difference = Math.atan2(b + c, a - d);
  const stretch = (Math.hypot(a + d, b - c) + Math.hypot(a - d, b + c)) / 2;
  return {
    axes,
    steps: [
      { rotation: (sum + difference) / 2, scaleX: stretch, scaleY: 1 / stretch },
      { rotation: (sum - difference) / 2, scaleX: 1, scaleY: 1 },
    ],
  };
}
