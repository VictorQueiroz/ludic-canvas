// The animated values of one root. With a motion compositor
// every handle is a mirror: commands go to the host at once, without a frame, and the host's
// events update the mirror and settle promises. Without one, the handles run on the TypeScript
// evaluator, sampled at each frame's time, and a changed value asks the painter for a frame.

import { defaultMotion, type MotionDefaults } from '../../motion/spec.ts';
import type { ExpressionStep } from '../../motion/expression.ts';
import type { AnimationSpec } from '../../motion/spec.ts';
import type { AnimatedNode, AnimatedValue } from './animated-value.ts';

/** A command to the motion compositor's animated values. */
export type AnimatedValueCommand =
  | { op: 'create'; handle: number; value: number }
  | { op: 'derive'; handle: number; input: number; expression: readonly ExpressionStep[] }
  | { op: 'snap'; handle: number; value: number }
  | { op: 'animate'; handle: number; target: number; spec: AnimationSpec<number>; velocity?: number; id: number }
  | { op: 'stop'; handle: number }
  | { op: 'destroy'; handle: number };

/** A layer channel an animated value drives: the motion compositor's per-component properties. */
export type AnimatedChannel = 'opacity' | 'translateX' | 'translateY' | 'scaleX' | 'scaleY' | 'rotation';

/**
 * What a frame binds: a layer channel shows a value times `factor` (in the layer record's units),
 * or a value follows a scroll region's offset (`offset` is the one the frame painted, for a region
 * the host does not scroll natively).
 */
export type AnimatedValueBinding =
  | { layer: number; channel: AnimatedChannel; handle: number; factor: number }
  | { handle: number; scrollRegion: number; offset: number };

/** The motion compositor's report on an animated value's animation. */
export interface AnimatedValueEvent {
  phase: 'started' | 'completed' | 'interrupted';
  handle: number;
  id: number;
  /** The value and velocity on screen at that moment. */
  value: number;
  velocity: number;
}

export class AnimatedValueSystem {
  readonly #nodes = new Map<number, AnimatedNode>();
  readonly #running = new Set<AnimatedValue>();
  readonly #send: ((commands: AnimatedValueCommand[]) => void) | undefined;
  #nextHandle = 0;
  #nextAnimation = 0;
  // Track pending writes by handle, without retaining abandoned React values.
  readonly #changed = new Set<number>();
  /** The evaluator's defaults, from the host's motion preferences. */
  defaults: () => MotionDefaults = () => defaultMotion;
  /** The user asked to reduce motion. */
  reducedMotion: () => boolean = () => false;
  /** The host duration multiplier, sampled when starting an animation. */
  animationScale: () => number = () => 1;
  /** Values changed here are shown by the next frame. */
  wake: () => void = () => {};
  readonly now: () => number;

  constructor(now: () => number, send?: (commands: AnimatedValueCommand[]) => void) {
    this.now = now;
    this.#send = send;
  }

  /** The host's motion compositor runs the values. */
  get native() {
    return this.#send !== undefined;
  }

  /** A value changed or animates on the TypeScript evaluator: the next frame must paint. */
  get animating() {
    return this.#changed.size > 0 || this.#running.size > 0;
  }

  register(node: AnimatedNode): number {
    const handle = ++this.#nextHandle;
    // Only a compositor sends events by handle. Do not retain idle local
    // values from abandoned React renders or inline derived expressions.
    if (this.native) this.#nodes.set(handle, node);
    return handle;
  }

  unregister(node: AnimatedNode) {
    if (this.native && !this.#nodes.delete(node.handle)) return;
    this.#running.delete(node as AnimatedValue);
    this.#changed.delete(node.handle);
    this.command({ op: 'destroy', handle: node.handle });
  }

  nextAnimation() {
    return ++this.#nextAnimation;
  }

  command(command: AnimatedValueCommand) {
    this.#send?.([command]);
  }

  /** A value changed without the compositor: the painter shows it in the next frame. */
  changed(value: AnimatedValue) {
    if (this.native) return;
    this.#changed.add(value.handle);
    this.wake();
  }

  /** The current frame already consumed this follower. Leave unrelated writes pending. */
  followed(value: AnimatedValue) {
    this.#changed.delete(value.handle);
    this.#running.delete(value);
  }

  run(value: AnimatedValue) {
    this.#running.add(value);
    this.wake();
  }

  /** Samples the values the TypeScript evaluator animates at the frame's time. */
  tick(now: number) {
    this.#changed.clear();
    for (const value of [...this.#running]) if (!value.tick(now)) this.#running.delete(value);
  }

  /** The motion compositor's report. */
  event(event: AnimatedValueEvent) {
    this.#nodes.get(event.handle)?.receive(event);
  }
}
