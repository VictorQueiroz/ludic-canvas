// Pointer velocity from its recent history, as Android's VelocityTracker (and Compose's) computes
// it: a least-squares quadratic fit over the last 100 ms of samples, whose slope at the newest
// sample is the velocity. Samples before a pause of 40 ms or more are not part of the motion, so a
// pointer that stops before it lifts releases with no velocity.

const HORIZON_MS = 100;
const STOPPED_MS = 40;
const SAMPLES = 20;

interface Sample {
  time: number;
  x: number;
  y: number;
}

export class VelocityTracker {
  #samples: Sample[] = [];

  reset() {
    this.#samples = [];
  }

  /** A position at `time` milliseconds. */
  addPosition(time: number, x: number, y: number) {
    if (![time, x, y].every(Number.isFinite)) return;
    const last = this.#samples.at(-1);
    if (last && time < last.time) this.reset();
    this.#samples.push({ time, x, y });
    if (this.#samples.length > SAMPLES) this.#samples.shift();
  }

  /** Average release speed over a short drag window, excluding a stale or reversed clock. */
  releaseY(now: number, windowMs: number) {
    const last = this.#samples.at(-1);
    if (!last || !Number.isFinite(now) || now < last.time || now - last.time > windowMs) return 0;
    const first = this.#samples.find((sample) => last.time - sample.time <= windowMs)!;
    const elapsed = last.time - first.time;
    return elapsed < 1 ? 0 : ((last.y - first.y) * 1000) / elapsed;
  }

  /** Points per second. Zero without movement in the last 100 ms. */
  velocity(): { x: number; y: number } {
    const samples = this.#recent();
    if (samples.length < 2) return { x: 0, y: 0 };
    const newest = samples[samples.length - 1]!.time;
    const times = samples.map((sample) => (sample.time - newest) / 1000);
    return {
      x: slope(
        times,
        samples.map((sample) => sample.x),
      ),
      y: slope(
        times,
        samples.map((sample) => sample.y),
      ),
    };
  }

  /** The newest samples back to the horizon or to a pause. */
  #recent(): Sample[] {
    const samples = this.#samples;
    const result: Sample[] = [];
    for (let index = samples.length - 1; index >= 0; index--) {
      const sample = samples[index]!;
      const newer = result[0];
      if (samples[samples.length - 1]!.time - sample.time > HORIZON_MS) break;
      if (newer && newer.time - sample.time >= STOPPED_MS) break;
      result.unshift(sample);
    }
    return result;
  }
}

/**
 * The derivative at t = 0 of the least-squares polynomial through (t, v): quadratic with three or
 * more distinct times, otherwise linear.
 */
function slope(t: readonly number[], v: readonly number[]): number {
  if (t.length >= 3) {
    const quadratic = fit(t, v, 3);
    if (quadratic) return quadratic[1]!;
  }
  return fit(t, v, 2)?.[1] ?? 0;
}

/** Coefficients b0..b(n-1) of the least-squares polynomial of n terms, or nothing when singular. */
function fit(t: readonly number[], v: readonly number[], n: number): number[] | undefined {
  // Normal equations A b = c with A[i][j] = Σ t^(i+j), c[i] = Σ v t^i.
  const a = Array.from({ length: n }, () => new Array<number>(n + 1).fill(0));
  for (let k = 0; k < t.length; k++)
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) a[i]![j]! += t[k]! ** (i + j);
      a[i]![n]! += v[k]! * t[k]! ** i;
    }
  for (let column = 0; column < n; column++) {
    let pivot = column;
    for (let row = column + 1; row < n; row++)
      if (Math.abs(a[row]![column]!) > Math.abs(a[pivot]![column]!)) pivot = row;
    if (Math.abs(a[pivot]![column]!) < 1e-12) return undefined;
    [a[column], a[pivot]] = [a[pivot]!, a[column]!];
    for (let row = 0; row < n; row++) {
      if (row === column) continue;
      const factor = a[row]![column]! / a[column]![column]!;
      for (let j = column; j <= n; j++) a[row]![j]! -= factor * a[column]![j]!;
    }
  }
  return a.map((row, i) => row[n]! / row[i]!);
}
