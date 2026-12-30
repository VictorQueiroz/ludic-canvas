// A clock that only moves when a test moves it, so motion is sampled at exact times instead of
// whenever the wall clock gets there. The headless host and the motion harness read it.
import type { HeadlessClock } from '../platform/host.ts';

export class ManualClock implements HeadlessClock {
  #now: number;

  constructor(start = 0) {
    if (!Number.isFinite(start)) throw new Error('A manual clock starts at a finite time');
    this.#now = start;
  }

  /** Milliseconds, like performance.now(). */
  now() {
    return this.#now;
  }

  /** Moves the clock forward by `milliseconds` and returns the new time. */
  advance(milliseconds: number) {
    if (!Number.isFinite(milliseconds) || milliseconds < 0)
      throw new Error(`A manual clock only moves forward, not by ${milliseconds} ms`);
    if (!Number.isFinite(this.#now + milliseconds)) throw new RangeError('Clock overflow');
    this.#now += milliseconds;
    return this.#now;
  }

  /** Moves the clock to `time`, which may not be earlier than now. */
  set(time: number) {
    if (!Number.isFinite(time) || time < this.#now)
      throw new Error(`A manual clock at ${this.#now} ms cannot go back to ${time} ms`);
    this.#now = time;
    return this.#now;
  }
}
