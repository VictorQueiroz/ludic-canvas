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
    const first = this.#samples.find((sample) => last.time - sample.time <= windowMs) ?? last;
    const elapsed = last.time - first.time;
    return elapsed < 1 ? 0 : ((last.y - first.y) * 1000) / elapsed;
  }

  /** Points per second. Zero without movement in the last 100 ms. */
  velocity(): { x: number; y: number } {
    const samples = this.#recent();
    const newest = samples.at(-1);
    if (!newest || samples.length < 2) return { x: 0, y: 0 };
    return { x: slope(samples, newest.time, 'x'), y: slope(samples, newest.time, 'y') };
  }

  /** The newest samples back to the horizon or to a pause. */
  #recent(): Sample[] {
    const samples = this.#samples;
    const result: Sample[] = [];
    const newest = samples.at(-1);
    if (!newest) return result;
    for (let index = samples.length - 1; index >= 0; index--) {
      const sample = samples[index];
      const newer = result[0];
      if (!sample || newest.time - sample.time > HORIZON_MS) break;
      if (newer && newer.time - sample.time >= STOPPED_MS) break;
      result.unshift(sample);
    }
    return result;
  }
}

/**
 * The derivative in seconds at `origin` of the least-squares polynomial through the samples:
 * quadratic with three or more distinct times, otherwise linear.
 */
function slope(samples: readonly Sample[], origin: number, axis: 'x' | 'y'): number {
  return (samples.length >= 3 ? fit(samples, origin, axis, 3) : undefined) ?? fit(samples, origin, axis, 2) ?? 0;
}

/** Linear coefficient of the least-squares polynomial of n terms, or nothing when singular. */
function fit(samples: readonly Sample[], origin: number, axis: 'x' | 'y', n: 2 | 3): number | undefined {
  // Normal equations A b = c with A[i][j] = Σ t^(i+j), c[i] = Σ v t^i, stored as rows [A | c].
  const width = n + 1;
  const a = new Float64Array(n * width);
  const at = (row: number, column: number) => a[row * width + column] ?? 0;
  for (const sample of samples) {
    const t = (sample.time - origin) / 1000;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) a[i * width + j] = at(i, j) + t ** (i + j);
      a[i * width + n] = at(i, n) + sample[axis] * t ** i;
    }
  }
  for (let column = 0; column < n; column++) {
    let pivot = column;
    for (let row = column + 1; row < n; row++) if (Math.abs(at(row, column)) > Math.abs(at(pivot, column))) pivot = row;
    if (Math.abs(at(pivot, column)) < 1e-12) return undefined;
    if (pivot !== column)
      for (let j = 0; j <= n; j++) {
        const value = at(column, j);
        a[column * width + j] = at(pivot, j);
        a[pivot * width + j] = value;
      }
    for (let row = 0; row < n; row++) {
      if (row === column) continue;
      const factor = at(row, column) / at(column, column);
      for (let j = column; j <= n; j++) a[row * width + j] = at(row, j) - factor * at(column, j);
    }
  }
  return at(1, n) / at(1, 1);
}
