// Motion values as component vectors: every type interpolates per component, so the
// evaluator works on number arrays.
import type { Color, MotionValue, Point, Transform } from './spec.ts';

export type ValueKind = 'scalar' | 'point' | 'color' | 'transform';

export function kindOf(value: MotionValue): ValueKind {
  if (typeof value === 'number') return 'scalar';
  if (Array.isArray(value)) return 'color';
  return 'translateX' in value ? 'transform' : 'point';
}

export function toVector(value: MotionValue): number[] {
  if (typeof value === 'number') return [value];
  if (Array.isArray(value)) return [...(value as Color)];
  if ('translateX' in value) {
    const t = value as Transform;
    return [t.translateX, t.translateY, t.scaleX, t.scaleY, t.rotation];
  }
  const p = value as Point;
  return [p.x, p.y];
}

export function fromVector(kind: ValueKind, v: readonly number[]): MotionValue {
  switch (kind) {
    case 'scalar':
      return v[0] ?? NaN;
    case 'point':
      return { x: v[0] ?? NaN, y: v[1] ?? NaN };
    case 'color':
      return [v[0] ?? NaN, v[1] ?? NaN, v[2] ?? NaN, v[3] ?? NaN];
    case 'transform':
      return {
        translateX: v[0] ?? NaN,
        translateY: v[1] ?? NaN,
        scaleX: v[2] ?? NaN,
        scaleY: v[3] ?? NaN,
        rotation: v[4] ?? NaN,
      };
  }
}

/**
 * Per component, the distance from the target under which a spring or a decay counts as
 * settled: a hundredth of a point for lengths, a thousandth for the rest. The velocity
 * threshold is the distance it would cover in one 60 Hz frame.
 */
export function settleThresholds(kind: ValueKind): number[] {
  switch (kind) {
    case 'scalar':
      return [0.001];
    case 'point':
      return [0.01, 0.01];
    case 'color':
      return [0.001, 0.001, 0.001, 0.001];
    case 'transform':
      return [0.01, 0.01, 0.001, 0.001, 0.001];
  }
}

export const velocityThreshold = (distance: number) => distance * 60;
