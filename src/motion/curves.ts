// Timing curves: the eased progress and its slope at a progress 0..1.
import type { Curve, MotionDefaults } from './spec.ts';

export interface Easing {
  /** Eased progress. */
  at(progress: number): number;
  /** d(eased progress) / d(progress). */
  slope(progress: number): number;
}

/** Cubic ease-out, 1 − (1 − t)³: a numeric `transition`'s curve. */
export const easeOut: Easing = {
  at: (t) => 1 - Math.pow(1 - t, 3),
  slope: (t) => 3 * (1 - t) * (1 - t),
};

export const linear: Easing = { at: (t) => t, slope: () => 1 };

const axis = (a: number, b: number, t: number) => ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t;
const axisSlope = (a: number, b: number, t: number) =>
  3 * (1 - 3 * b + 3 * a) * t * t + 2 * (3 * b - 6 * a) * t + 3 * a;

/** A CSS cubic-bezier(x1, y1, x2, y2). */
export function cubicBezier([x1, y1, x2, y2]: readonly [number, number, number, number]): Easing {
  if (x1 === y1 && x2 === y2) return linear;
  // The curve's parameter for an x: Newton's method, then bisection where it stalls.
  const solve = (x: number) => {
    // At a stationary point a tiny x residual can still hide a large parameter error.
    // Invert the flat interior case directly to avoid cancellation around the midpoint.
    if (x1 === 1 && x2 === 0) return 0.5 + Math.cbrt((x - 0.5) / 4);
    let low = 0;
    let high = 1;
    let t = x;
    for (let step = 0; high - low > 1e-12; step++) {
      const error = axis(x1, x2, t) - x;
      if (error === 0) return t;
      if (error < 0) low = t;
      else high = t;
      const next = step < 8 ? t - error / axisSlope(x1, x2, t) : NaN;
      t = next > low && next < high ? next : (low + high) / 2;
    }
    return t;
  };
  return {
    at: (x) => (x <= 0 ? 0 : x >= 1 ? 1 : axis(y1, y2, solve(x))),
    slope: (x) => {
      const t = solve(Math.min(1, Math.max(0, x)));
      // Coincident handles: take the direction of the next distinct control point.
      if (t === 0 && x1 === 0 && y1 === 0) return x2 !== 0 ? y2 / x2 : y2 === 0 ? 1 : 0;
      if (t === 1 && x2 === 1 && y2 === 1) return x1 !== 1 ? (1 - y1) / (1 - x1) : y1 === 1 ? 1 : 0;
      const dx = axisSlope(x1, x2, t);
      return Math.abs(dx) < 1e-9 ? 0 : axisSlope(y1, y2, t) / dx;
    },
  };
}

/** Compare discrete edges on the caller's clock instead of flooring a rounded progress. */
export function stepProgress(
  count: number,
  jump: 'start' | 'end' | undefined,
  reached: (step: number, count: number) => boolean,
) {
  const n = Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(count)));
  let low = 0,
    high = n;
  while (low < high) {
    const mid = low + Math.ceil((high - low) / 2);
    if (reached(mid, n)) low = mid;
    else high = mid - 1;
  }
  return Math.min(1, (low + (jump === 'start' ? 1 : 0)) / n);
}

/** CSS steps(count, jump-end) or steps(count, jump-start). */
export function steps(count: number, jump: 'start' | 'end' = 'end'): Easing {
  return {
    at: (t) => stepProgress(count, jump, (step, n) => t >= step / n),
    slope: () => 0,
  };
}

/** The easing for a curve; `undefined` is the cubic ease-out. */
export function easing(curve: Curve | undefined, defaults: MotionDefaults, fallback: Easing = easeOut): Easing {
  if (curve === undefined) return fallback;
  if (curve === 'linear') return linear;
  if (curve === 'platform') return cubicBezier(defaults.curve);
  if ('cubicBezier' in curve) return cubicBezier(curve.cubicBezier);
  return steps(curve.steps, curve.jump);
}
