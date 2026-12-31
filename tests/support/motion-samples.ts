import { nth } from './narrow.ts';
// Keep the assertions structural: motion samples and recorded channels can be
// checked without importing the evaluator or duplicating its interpolation.
type Channels =
  | number
  | readonly number[]
  | { x: number; y: number }
  | { translateX: number; translateY: number; scaleX: number; scaleY: number; rotation: number };

interface Sample {
  value: Channels;
  velocity: Channels;
  settled: boolean;
}

function components(value: Channels, name: string) {
  const values =
    typeof value === 'number'
      ? [value]
      : 'translateX' in value
        ? [value.translateX, value.translateY, value.scaleX, value.scaleY, value.rotation]
        : 'x' in value
          ? [value.x, value.y]
          : value;
  if (!values.length) throw new Error(`${name} has no components`);
  for (const [i, component] of values.entries())
    if (!Number.isFinite(component)) throw new Error(`${name}[${i}] is ${component}, expected a finite number`);
  return values;
}

/** Absolute tolerance applies to each channel, not the vector's magnitude. */
export function expectClose(actual: Channels, expected: Channels, tolerance = 1e-3, name = 'value') {
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('Expected a finite nonnegative tolerance');
  const a = components(actual, name);
  const b = components(expected, `expected ${name}`);
  if (a.length !== b.length) throw new Error(`${name}: ${a.length} components, expected ${b.length}`);
  for (const [i, value] of a.entries()) {
    if (Math.abs(value - nth(b, i)) > tolerance)
      throw new Error(`${name}${a.length > 1 ? `[${i}]` : ''} is ${value}, expected ${b[i]} within ${tolerance}`);
  }
}

/** Settled samples have no residual velocity, even when no target is supplied. */
export function expectSettled(sample: Sample, target?: Channels, tolerance?: number) {
  if (!sample.settled) throw new Error(`Animation still running at ${JSON.stringify(sample.value)}`);
  const value = components(sample.value, 'settled value');
  expectClose(
    sample.velocity,
    value.map(() => 0),
    tolerance,
    'settled velocity',
  );
  if (target !== undefined) expectClose(value, target, tolerance, 'settled value');
}

/** Check the velocity in units per second at the instant a new target takes over. */
export function expectInterrupted(sample: Sample, velocity: Channels, tolerance?: number) {
  if (sample.settled) throw new Error(`Animation already settled at ${JSON.stringify(sample.value)}`);
  const value = components(sample.value, 'interrupted value');
  const speed = components(sample.velocity, 'interrupted velocity');
  if (speed.length !== value.length)
    throw new Error(`Interrupted velocity: ${speed.length} components, expected ${value.length}`);
  expectClose(speed, velocity, tolerance, 'interrupted velocity');
}
