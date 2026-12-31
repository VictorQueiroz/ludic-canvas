// Evaluate serializable expressions and track slopes for derived velocities.

/** x · scale + offset. */
export interface LinearStep {
  op: 'linear';
  scale: number;
  offset: number;
}
/** x limited to [min, max]. */
export interface ClampStep {
  op: 'clamp';
  min: number;
  max: number;
}
/**
 * Piecewise linear between ascending `input` stops and their `output` values; outside the stops
 * it extends the first or last segment. Follow it
 * with a clamp step to hold the ends.
 */
export interface InterpolateStep {
  op: 'interpolate';
  input: readonly number[];
  output: readonly number[];
}
export type ExpressionStep = LinearStep | ClampStep | InterpolateStep;

/** Applies the steps in order; `slope` is d value / d input. */
export function evaluateExpression(steps: readonly ExpressionStep[], input: number): { value: number; slope: number } {
  let value = input,
    slope = 1;
  for (const step of steps) {
    if (step.op === 'linear') {
      value = value * step.scale + step.offset;
      slope *= step.scale;
    } else if (step.op === 'clamp') {
      if (value <= step.min || value >= step.max) slope = 0;
      value = Math.min(step.max, Math.max(step.min, value));
    } else {
      const { input: stops, output } = step;
      // Validation requires at least two stops and one output for each.
      let segment = 0;
      while (segment + 2 < stops.length && value >= (stops[segment + 1] ?? NaN)) segment++;
      const start = stops[segment] ?? NaN,
        base = output[segment] ?? NaN;
      const span = (stops[segment + 1] ?? NaN) - start;
      const rate = span > 0 ? ((output[segment + 1] ?? NaN) - base) / span : 0;
      value = base + (value - start) * rate;
      slope *= rate;
    }
  }
  return { value, slope };
}

/** Throws when a step would be rejected by the native evaluator. */
export function validateExpression(steps: readonly ExpressionStep[]): void {
  const finite = (...values: readonly number[]) => values.every(Number.isFinite);
  if (steps.length > 16) throw new Error('An expression has at most 16 steps');
  for (const step of steps) {
    if (step.op === 'linear' && finite(step.scale, step.offset)) continue;
    if (step.op === 'clamp' && finite(step.min, step.max) && step.min <= step.max) continue;
    if (
      step.op === 'interpolate' &&
      step.input.length >= 2 &&
      step.input.length <= 64 &&
      step.input.length === step.output.length &&
      finite(...step.input, ...step.output) &&
      step.input.every((stop, index) => index === 0 || stop >= (step.input[index - 1] ?? NaN))
    )
      continue;
    throw new Error(`Invalid expression step: ${JSON.stringify(step)}`);
  }
}
