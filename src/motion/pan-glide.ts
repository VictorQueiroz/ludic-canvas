import type { Point } from './spec.ts';
import { oscillator } from './spring.ts';

// A critically damped return with v0 = -omega * distance is a pure
// exponential. After 80 ms the remaining distance has fallen by 1/e.
const DECAY_MS = 80;
const FRESH_MS = 75;
const omega = 1000 / DECAY_MS;
const spring = oscillator({ mass: 1, stiffness: omega ** 2, damping: 2 * omega });

function velocity(previous: number, delta: number, elapsed: number) {
  return (elapsed > FRESH_MS ? 0 : 0.3 * previous) + 0.7 * Math.max(-3, Math.min(3, delta / elapsed));
}

function remaining(distance: number, seconds: number) {
  const [offset] = spring.at(distance, -omega * distance, seconds);
  return Math.abs(offset) < 0.5 ? 0 : offset;
}

interface Run {
  position: Point;
  start: number;
  last: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
}

/**
 * Momentum for an unbounded two-axis pan. Use one instance per gesture owner
 * and a single monotonic clock in milliseconds. The application applies drag
 * deltas; only tick changes the position. No timers or frame callbacks.
 */
export class PanGlide {
  #last?: number;
  #vx = 0;
  #vy = 0;
  #run?: Run;

  /** Cancel tracking or playback without moving the position. */
  stop() {
    this.#last = this.#run = undefined;
    this.#vx = this.#vy = 0;
  }

  /** Begin tracking on pointer down, replacing any previous gesture. */
  start(now: number) {
    this.stop();
    if (Number.isFinite(now)) this.#last = now;
  }

  /** Record a signed delta in logical points. Each axis is capped at 3 points/ms before smoothing. */
  track(dx: number, dy: number, now: number) {
    if (this.#last === undefined) return;
    if (!Number.isFinite(now) || !Number.isFinite(dx) || !Number.isFinite(dy) || now < this.#last) return this.stop();
    const elapsed = Math.max(8, now - this.#last);
    this.#last = now;
    this.#vx = velocity(this.#vx, dx, elapsed);
    this.#vy = velocity(this.#vy, dy, elapsed);
  }

  /** Start playback if the last sample is at most 75 ms old and speed reaches 0.08 points/ms. */
  release(position: Point, now: number, reducedMotion = false): boolean {
    const last = this.#last;
    const vx = this.#vx;
    const vy = this.#vy;
    this.stop();
    if (
      reducedMotion ||
      last === undefined ||
      !Number.isFinite(now) ||
      now < last ||
      now - last > FRESH_MS ||
      Math.hypot(vx, vy) < 0.08 ||
      !Number.isFinite(position.x) ||
      !Number.isFinite(position.y)
    )
      return false;
    const dx = vx * DECAY_MS;
    const dy = vy * DECAY_MS;
    this.#run = { position, start: now, last: now, x: position.x + dx, y: position.y + dy, dx, dy };
    return true;
  }

  /**
   * Write the current sample and return whether another frame is needed.
   * A replacement object or reduced motion cancels without writing.
   * Draw the final sample even when this returns false.
   */
  tick(position: Point, now: number, reducedMotion = false): boolean {
    const run = this.#run;
    if (!run) return false;
    if (reducedMotion || position !== run.position || !Number.isFinite(now)) {
      this.stop();
      return false;
    }
    if (now < run.last) return true;
    run.last = now;
    const seconds = (now - run.start) / 1000;
    const x = remaining(run.dx, seconds);
    const y = remaining(run.dy, seconds);
    position.x = run.x - x;
    position.y = run.y - y;
    if (x || y) return true;
    this.#run = undefined;
    return false;
  }
}
