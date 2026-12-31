import { scaled } from './transition-spec.ts';
import { sampleOnClock } from '../../motion/sample.ts';
import { carriesVelocity, type AnimationSpec } from '../../motion/spec.ts';
import { evaluateExpression, validateExpression, type ExpressionStep } from '../../motion/expression.ts';
import type { AnimatedValueEvent, AnimatedValueSystem } from './values.ts';

/** How an animation ended: where the value was and how fast it moved (units per second). */
export interface AnimationResult {
  value: number;
  velocity: number;
}

/** `animateTo`'s promise rejects with this when a snap, another animation or a stop interrupts it. */
export class AnimationInterrupted extends Error implements AnimationResult {
  readonly value: number;
  readonly velocity: number;
  constructor(value: number, velocity: number) {
    super('The animation was interrupted');
    this.name = 'AnimationInterrupted';
    this.value = value;
    this.velocity = velocity;
  }
}

/** A value the engine computes: an animated value or one derived from it. */
export abstract class AnimatedNode {
  #destroyed = false;
  protected alive() {
    if (this.#destroyed) throw new Error('Animated value is destroyed');
  }
  belongsTo(system: AnimatedValueSystem) {
    return !this.#destroyed && system === this.system;
  }
  readonly handle: number;
  protected readonly system: AnimatedValueSystem;
  constructor(system: AnimatedValueSystem) {
    this.system = system;
    this.handle = system.register(this);
  }
  /** The value on screen as the engine last reported it. */
  abstract get value(): number;
  /** Units per second, as the engine last reported it. */
  abstract get velocity(): number;
  /** A value the engine derives from this one each frame. */
  map(...steps: ExpressionStep[]): DerivedValue {
    return new DerivedValue(this.system, this, steps);
  }
  /** value · scale + offset. */
  linear(scale: number, offset = 0): DerivedValue {
    return this.map({ op: 'linear', scale, offset });
  }
  /** The value limited to [min, max]. */
  clamp(min: number, max: number): DerivedValue {
    return this.map({ op: 'clamp', min, max });
  }
  /** Piecewise linear from ascending `input` stops to `output`; extends beyond the ends. */
  interpolate(input: readonly number[], output: readonly number[]): DerivedValue {
    return this.map({ op: 'interpolate', input, output });
  }
  /** Releases the engine's copy. A destroyed value keeps its last value. */
  destroy() {
    this.#destroyed = true;
    this.system.unregister(this);
  }
  /** @internal The engine's report on this value. */
  receive(_event: AnimatedValueEvent) {}
}

/** A value derived from another by an expression, evaluated by the engine. */
export class DerivedValue extends AnimatedNode {
  #snapshot?: AnimationResult;
  override destroy() {
    this.#snapshot ??= { value: this.value, velocity: this.velocity };
    super.destroy();
  }
  readonly input: AnimatedNode;
  readonly steps: readonly ExpressionStep[];
  constructor(system: AnimatedValueSystem, input: AnimatedNode, steps: readonly ExpressionStep[]) {
    if (!input.belongsTo(system)) throw new Error('Expected a live value from this system');
    validateExpression(steps);
    super(system);
    this.input = input;
    this.steps = steps;
    system.command({ op: 'derive', handle: this.handle, input: input.handle, expression: steps });
  }
  get value() {
    return this.#snapshot?.value ?? evaluateExpression(this.steps, this.input.value).value;
  }
  get velocity() {
    return this.#snapshot?.velocity ?? evaluateExpression(this.steps, this.input.value).slope * this.input.velocity;
  }
}

interface Pending {
  resolve(result: AnimationResult): void;
  reject(reason: AnimationInterrupted): void;
}

/** An animation the TypeScript evaluator runs, when no motion compositor does. */
interface LocalAnimation {
  id: number;
  spec: AnimationSpec<number>;
  from: number;
  target: number;
  start: number;
  initialVelocity: number | undefined;
}

export class AnimatedValue extends AnimatedNode {
  #value: number;
  #velocity = 0;
  /** The animation this handle started last, until it ends. */
  #current: number | undefined;
  #hostTarget: { value: number; instant: boolean } | undefined;
  /** The animation stop() interrupted, until the engine reports where it stopped. */
  #stopped: number | undefined;
  readonly #pending = new Map<number, Pending>();
  #local: LocalAnimation | undefined;

  constructor(system: AnimatedValueSystem, initial: number) {
    if (!Number.isFinite(initial)) throw new Error('An animated value starts at a finite number');
    super(system);
    this.#value = initial;
    system.command({ op: 'create', handle: this.handle, value: initial });
  }

  get value() {
    return this.#value;
  }
  get velocity() {
    return this.#velocity;
  }
  get isRunning() {
    return this.#current !== undefined;
  }

  /**
   * Animates to `target`. Springs and decay start with `initialVelocity` (units per second), or
   * the velocity on screen; a gesture's release velocity hands its motion to the animation with no
   * jump. Resolves when the animation completes; rejects with `AnimationInterrupted`, once, when a
   * snap, another animation or a stop interrupts it. A decay that stops away from `target`
   * resolves where it stopped, and the value stays there. Under Reduce Motion a spec whose
   * `reducedMotion` is 'instant' snaps to `target` instead; others run as given, since the caller
   * knows whether the value moves or fades something.
   */
  animateTo(target: number, spec: AnimationSpec<number>, initialVelocity?: number): Promise<AnimationResult> {
    this.alive();
    if (initialVelocity !== undefined && !Number.isFinite(initialVelocity)) throw new Error('Expected finite velocity');
    if (!Number.isFinite(target)) throw new Error('An animated value animates to a finite number');
    const scale = this.system.animationScale();
    if (scale === 0 || (spec.reducedMotion === 'instant' && this.system.reducedMotion())) {
      this.snapTo(target);
      return Promise.resolve({ value: target, velocity: 0 });
    }
    if (scale !== 1) spec = scaled(spec, scale);
    const id = this.system.nextAnimation();
    const promise = new Promise<AnimationResult>((resolve, reject) => this.#pending.set(id, { resolve, reject }));
    // Interrupting an animation nobody awaits is not an error.
    promise.catch(() => {});
    if (this.system.native) {
      const previous = this.#current;
      const previousTarget = this.#hostTarget;
      this.#hostTarget = { value: target, instant: spec.reducedMotion === 'instant' };
      this.#current = id;
      this.#stopped = undefined;
      try {
        this.system.command({
          op: 'animate',
          handle: this.handle,
          target,
          spec,
          ...(initialVelocity !== undefined ? { velocity: initialVelocity } : {}),
          id,
        });
      } catch (error) {
        this.#current = previous;
        this.#hostTarget = previousTarget;
        this.#pending.delete(id);
        throw error;
      }
      return promise;
    } else {
      const now = this.system.now();
      const retarget = this.#interruptLocal(now);
      this.#local = {
        id,
        spec,
        from: this.#value,
        target,
        start: now,
        initialVelocity:
          carriesVelocity(spec) && (retarget || initialVelocity !== undefined || spec.type !== 'timing')
            ? (initialVelocity ?? this.#velocity)
            : undefined,
      };
      this.#velocity = this.#local.initialVelocity ?? 0;
      this.system.run(this);
    }
    this.#current = id;
    return promise;
  }

  /** @internal Complete, rather than interrupt, when the platform disables motion. */
  finishHosted() {
    if (this.#current === undefined || !this.#hostTarget) return;
    if (!this.#hostTarget.instant && this.system.animationScale() !== 0) return;
    const { value } = this.#hostTarget;
    // Retire this id before the host can synchronously report the snap as an interruption.
    this.receive({ phase: 'completed', id: this.#current, handle: this.handle, value, velocity: 0 });
    this.system.command({ op: 'snap', handle: this.handle, value });
  }

  /** Shows `value` at once, interrupting what runs; for a gesture, call it on every move. */
  snapTo(value: number) {
    this.alive();
    if (!Number.isFinite(value)) throw new Error('An animated value snaps to a finite number');
    this.#stopped = undefined;
    if (this.system.native) this.system.command({ op: 'snap', handle: this.handle, value });
    else this.#interruptLocal(this.system.now());
    this.#current = undefined;
    this.#value = value;
    this.#velocity = 0;
    this.system.changed(this);
  }

  /** Stops the running animation where it is; its promise rejects. */
  stop() {
    if (this.#current === undefined) return;
    if (this.system.native) {
      this.#stopped = this.#current;
      this.system.command({ op: 'stop', handle: this.handle });
    } else this.#interruptLocal(this.system.now());
    this.#current = undefined;
    this.#velocity = 0;
  }

  override destroy() {
    super.destroy();
    for (const pending of this.#pending.values()) pending.reject(new AnimationInterrupted(this.#value, this.#velocity));
    this.#pending.clear();
    this.#current = this.#local = undefined;
  }

  /** @internal Follows a scroll region's offset, read when the frame paints. */
  follow(offset: number, frameTime?: number) {
    // A scroll region, not a running tween, owns the bound value. Sample any
    // interruption on the frame clock, even when the two positions coincide.
    if (this.#local && frameTime !== undefined) {
      this.#interruptLocal(frameTime);
      this.#current = undefined;
    }
    if (frameTime !== undefined) this.system.followed(this);
    if (offset === this.#value && !this.#velocity) return;
    this.#value = offset;
    this.#velocity = 0;
    // During a frame the painter will already consume this sample.
    if (frameTime === undefined) this.system.changed(this);
  }

  /** @internal The motion compositor's report. */
  override receive(event: AnimatedValueEvent) {
    // A start and a completion set the value; an interruption leaves the value its cause set (a
    // snap, or the next animation's start), unless a stop left the value where it was.
    if (!this.system.native || !this.#pending.has(event.id)) return;
    if (
      (event.id === this.#current && event.phase !== 'interrupted') ||
      (event.id === this.#stopped && event.phase !== 'started')
    ) {
      this.#value = event.value;
      this.#velocity = event.phase === 'started' ? event.velocity : 0;
    }
    if (event.phase === 'started') return;
    if (event.id === this.#current) this.#current = undefined;
    if (event.id === this.#stopped) this.#stopped = undefined;
    this.#settle(event.id, event.phase === 'completed', event.value, event.velocity);
  }

  /** @internal Samples the local animation at `now`; false once it ended. */
  tick(now: number): boolean {
    const animation = this.#local;
    if (!animation) return false;
    // A live zero scale completes the original promise, unlike an interrupting snapTo.
    const { value, velocity, settled } =
      this.system.animationScale() === 0 || (animation.spec.reducedMotion === 'instant' && this.system.reducedMotion())
        ? { value: animation.target, velocity: 0, settled: true }
        : this.#sample(animation, now);
    this.#value = value;
    this.#velocity = velocity;
    if (!settled) return true;
    this.#velocity = 0;
    this.#local = undefined;
    if (this.#current === animation.id) this.#current = undefined;
    this.#settle(animation.id, true, this.#value, 0);
    return false;
  }

  #sample(animation: LocalAnimation, now: number) {
    return sampleOnClock(
      animation.spec,
      animation.from,
      animation.target,
      Math.max(now, animation.start),
      animation.start,
      animation.initialVelocity,
      this.system.defaults(),
    );
  }

  /** Only a run still active at the command time supplies a retarget velocity. */
  #interruptLocal(now: number): boolean {
    const animation = this.#local;
    if (!animation) return false;
    const { value, velocity, settled } = this.#sample(animation, now);
    this.#value = value;
    this.#velocity = velocity;
    this.#local = undefined;
    if (settled) {
      this.#velocity = 0;
    }
    this.#settle(animation.id, settled, this.#value, this.#velocity);
    return !settled;
  }

  #settle(id: number, completed: boolean, value: number, velocity: number) {
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    if (completed) pending.resolve({ value, velocity });
    else pending.reject(new AnimationInterrupted(value, velocity));
  }
}
