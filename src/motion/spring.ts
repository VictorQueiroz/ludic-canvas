// Closed-form oscillator for all three damping regimes.
import type { MotionDefaults, PerceptualSpringSpec, PhysicalSpringSpec } from './spec.ts';

/** Mass, stiffness and damping. */
export interface SpringParameters {
  mass: number;
  stiffness: number;
  damping: number;
}

/** Converts a perceptual spring (response in milliseconds) to physical parameters with mass 1. */
export function springParameters(
  spec: PerceptualSpringSpec | PhysicalSpringSpec,
  defaults: MotionDefaults,
): SpringParameters {
  if ('stiffness' in spec) return { mass: spec.mass, stiffness: spec.stiffness, damping: spec.damping };
  const response = Math.max(1e-3, (spec.response ?? defaults.spring.response) / 1000);
  const fraction = Math.max(0, spec.dampingFraction ?? defaults.spring.dampingFraction);
  const omega = (2 * Math.PI) / response;
  return { mass: 1, stiffness: omega * omega, damping: 2 * fraction * omega };
}

/**
 * One component's motion: displacement from the target x0 and velocity v0 (units per second) at
 * time 0, sampled at `seconds`. Returns the displacement and the velocity.
 */
export interface Oscillator {
  at(x0: number, v0: number, seconds: number): [displacement: number, velocity: number];
  /**
   * A bound on |displacement| and |velocity| that decreases once past `peak`, as terms
   * Σ (p + q·t)·e^(−λ·t). The settling time is found on this bound, not on the oscillation.
   */
  bound(x0: number, v0: number): { displacement: Term[]; velocity: Term[] };
}

export interface Term {
  p: number;
  q: number;
  lambda: number;
}

export function oscillator({ mass, stiffness, damping }: SpringParameters): Oscillator {
  const omega = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (Math.abs(zeta - 1) < 1e-6) {
    // Critically damped: x = e^(−ω·t)·(A + B·t).
    return {
      at: (x0, v0, t) => {
        const b = v0 + omega * x0;
        const e = Math.exp(-omega * t);
        return [e * (x0 + b * t), e * (b - omega * (x0 + b * t))];
      },
      bound: (x0, v0) => {
        const b = v0 + omega * x0;
        return {
          displacement: [{ p: Math.abs(x0), q: Math.abs(b), lambda: omega }],
          velocity: [{ p: Math.abs(b - omega * x0), q: omega * Math.abs(b), lambda: omega }],
        };
      },
    };
  }
  if (zeta < 1) {
    // Underdamped: x = e^(−a·t)·(A·cos(w·t) + B·sin(w·t)).
    const a = zeta * omega;
    const w = omega * Math.sqrt(1 - zeta * zeta);
    return {
      at: (x0, v0, t) => {
        const b = (v0 + a * x0) / w;
        const e = Math.exp(-a * t);
        const c = Math.cos(w * t);
        const s = Math.sin(w * t);
        return [e * (x0 * c + b * s), e * ((b * w - a * x0) * c - (a * b + x0 * w) * s)];
      },
      bound: (x0, v0) => {
        const amplitude = Math.hypot(x0, (v0 + a * x0) / w);
        return {
          displacement: [{ p: amplitude, q: 0, lambda: a }],
          velocity: [{ p: omega * amplitude, q: 0, lambda: a }],
        };
      },
    };
  }
  // Overdamped: x = C1·e^(r1·t) + C2·e^(r2·t).
  const root = omega * Math.sqrt(zeta * zeta - 1);
  const r1 = -zeta * omega + root;
  const r2 = -zeta * omega - root;
  const parts = (x0: number, v0: number) => {
    const c2 = (v0 - r1 * x0) / (r2 - r1);
    return [x0 - c2, c2] as const;
  };
  return {
    at: (x0, v0, t) => {
      const [c1, c2] = parts(x0, v0);
      const e1 = Math.exp(r1 * t);
      const e2 = Math.exp(r2 * t);
      return [c1 * e1 + c2 * e2, r1 * c1 * e1 + r2 * c2 * e2];
    },
    bound: (x0, v0) => {
      const [c1, c2] = parts(x0, v0);
      return {
        displacement: [
          { p: Math.abs(c1), q: 0, lambda: -r1 },
          { p: Math.abs(c2), q: 0, lambda: -r2 },
        ],
        velocity: [
          { p: Math.abs(r1 * c1), q: 0, lambda: -r1 },
          { p: Math.abs(r2 * c2), q: 0, lambda: -r2 },
        ],
      };
    },
  };
}

const evaluateBound = (terms: readonly Term[], t: number) =>
  terms.reduce((sum, { p, q, lambda }) => sum + (p + q * t) * Math.exp(-lambda * t), 0);

/**
 * The first time, in seconds, after which every bound stays under its threshold: Infinity for a
 * spring without damping. Bisection on the decreasing part of the bound, the same in both languages.
 */
export function settleTime(bounds: readonly { terms: readonly Term[]; threshold: number }[]): number {
  let start = 0;
  for (const { terms } of bounds)
    for (const { p, q, lambda } of terms) {
      if (!(p > 0 || q > 0)) continue;
      if (!(lambda > 0)) return Infinity;
      if (q > 0) start = Math.max(start, 1 / lambda - p / q);
    }
  const above = (t: number) => bounds.some(({ terms, threshold }) => evaluateBound(terms, t) >= threshold);
  // Below at its peak: the bound settled at once, or somewhere before the peak.
  if (!above(start)) return above(0) ? start : 0;
  let end = Math.max(1, start * 2);
  for (let doubling = 0; above(end); doubling++) {
    if (doubling >= 40) return Infinity;
    end *= 2;
  }
  let low = start;
  for (let step = 0; step < 60; step++) {
    const middle = (low + end) / 2;
    if (above(middle)) low = middle;
    else end = middle;
  }
  return end;
}
