import { activeDuration, sampleOnClock, type VectorSpec } from '../motion/sample.ts';
import { carriesVelocity, defaultMotion, type MotionValue, type Sample, type Transform } from '../motion/spec.ts';
import { kindOf, settleThresholds, toVector } from '../motion/values.ts';
import type { LayerAnimation, LayerAnimationEvent, LayerProperty } from './contracts.ts';
import { checkId } from './layer-cache.ts';
import { copyLayerAnimation } from './timeline-command.ts';

interface Run {
  change: LayerAnimation;
  spec: NonNullable<LayerAnimation['spec']>;
  start: number;
  from: MotionValue;
  velocity?: MotionValue;
  sample: Sample;
}
const color = new Set<LayerProperty>(['background', 'borderColor', 'color', 'tint']);
const scalar = new Set<LayerProperty>([
  'anchorX',
  'anchorY',
  'opacity',
  'translateX',
  'translateY',
  'scaleX',
  'scaleY',
  'rotation',
  'cornerRadius',
  'moveX',
  'moveY',
  'hover',
  'press',
  'focus',
  'glowPulse',
  'dashOffset',
  'fill',
  'progressBar',
  'progressRing',
  'mix',
]);
export const key = (layer: number, property: LayerProperty) => layer + ':' + property;

function validate(change: LayerAnimation) {
  checkId(change.layer);
  const kind = color.has(change.property) ? 'color' : change.property === 'transform' ? 'transform' : 'scalar';
  if (change.target === undefined || (kind === 'scalar' && !scalar.has(change.property)))
    throw new Error('Invalid layer property');
  const values = [change.target, change.from, change.velocity];
  if (change.spec?.type === 'keyframes') for (const frame of change.spec.frames) values.push(frame.value);
  for (const value of values) {
    if (value === undefined) continue;
    const vector = toVector(value);
    if (
      kindOf(value) !== kind ||
      (kind === 'color' && vector.length !== 4) ||
      !vector.every((v) => Number.isFinite(Math.fround(v)))
    )
      throw new Error('Invalid layer animation value');
  }
  if (change.id !== undefined && !Number.isSafeInteger(change.id)) throw new Error('Invalid layer animation id');
}

function report(events: LayerAnimationEvent[], run: Run, phase: LayerAnimationEvent['phase']) {
  const { layer, property, id } = run.change;
  if (id !== undefined)
    events.push({ layer, property, id, phase, value: run.sample.value, velocity: run.sample.velocity });
}

function at(run: Run, now: number) {
  const { change, spec, from, start, velocity } = run;
  return sampleOnClock(spec, from, change.target, Math.max(now, start), start, velocity, defaultMotion);
}

function lasts({ spec, from, change, velocity }: Run) {
  const vector: VectorSpec =
    spec.type === 'keyframes'
      ? { ...spec, frames: spec.frames.map((frame) => ({ ...frame, value: toVector(frame.value) })) }
      : spec;
  const thresholds = settleThresholds(kindOf(from));
  const speed = velocity === undefined ? undefined : toVector(velocity);
  return activeDuration(vector, toVector(from), toVector(change.target), speed, { thresholds });
}

/** Independent property clocks, with a retained presentation for non-target endpoints. */
export class LayerAnimations {
  #runs = new Map<string, Run>();
  #events: LayerAnimationEvent[] = [];
  #active = 0;

  submit(
    changes: readonly LayerAnimation[] = [],
    layers: ReadonlySet<number>,
    now: number,
    blends?: ReadonlySet<string>,
  ) {
    if (!changes.length && !this.#runs.size) return;
    const present = (change: LayerAnimation) =>
      change.property === 'hover' || change.property === 'press' || change.property === 'focus'
        ? blends?.has(key(change.layer, change.property))
        : layers.has(change.layer);
    // Build an entire transaction before installing clocks or publishing events.
    const next = new Map<string, Run>();
    const events: LayerAnimationEvent[] = [];
    const pending = new Map<string, LayerAnimation>();
    for (const input of changes) {
      const change = copyLayerAnimation(input);
      const k = key(change.layer, change.property);
      if (pending.has(k) || (!present(change) && change.spec)) throw new Error('Invalid layer animation target');
      validate(change);
      pending.set(k, change);
    }
    let active = 0;
    for (const [k, old] of this.#runs) {
      const run = old.sample.settled ? old : { ...old, sample: at(old, now) };
      if (!old.sample.settled && run.sample.settled) report(events, run, 'completed');
      if (!run.sample.settled && (!present(run.change) || pending.has(k))) report(events, run, 'interrupted');
      if (present(run.change)) next.set(k, run);
    }
    for (const [k, change] of pending) {
      const prior = next.get(k);
      next.delete(k);
      if (!change.spec) continue;
      const move = change.property === 'moveX' || change.property === 'moveY';
      const from = move
        ? Number(prior?.sample.value ?? 0) + Number(change.from ?? 0)
        : (prior?.sample.value ?? change.from ?? change.target);
      const velocity =
        change.velocity ??
        (prior && !prior.sample.settled && carriesVelocity(change.spec) ? prior.sample.velocity : undefined);
      const sample = sampleOnClock(change.spec, from, change.target, now, now, velocity, defaultMotion);
      const run = { change, spec: change.spec, start: now, from, velocity, sample };
      next.set(k, run);
      report(events, run, 'started');
      if (sample.settled) report(events, run, 'completed');
    }
    for (const run of next.values()) if (!run.sample.settled) active++;
    this.#runs = next;
    this.#active = active;
    for (const event of events) this.#events.push(event);
  }
  sample(now: number) {
    if (!this.#active) return;
    for (const run of this.#runs.values()) {
      if (run.sample.settled) continue;
      run.sample = at(run, now);
      if (run.sample.settled) {
        this.#active--;
        report(this.#events, run, 'completed');
      }
    }
  }
  presented(layer: number, property: LayerProperty) {
    if (!this.#runs.size) return;
    const own = this.#runs.get(key(layer, property));
    if (own) return own.sample.value;
    const transform = this.#runs.get(key(layer, 'transform'))?.sample.value as Transform | undefined;
    if (transform && Object.hasOwn(transform, property)) return transform[property as keyof Transform];
  }
  running() {
    return this.#active > 0;
  }
  /** The value at a time from now on, if nothing replaces the motion. */
  ahead(layer: number, property: LayerProperty, time: number) {
    const run = this.#runs.get(key(layer, property));
    return run && (run.sample.settled ? run.sample : at(run, time)).value;
  }
  /** When the last of these properties comes to rest. Infinity for one that never does. */
  restsAt(layer: number, properties: readonly LayerProperty[]) {
    let end = -Infinity;
    for (const property of properties) {
      const run = this.#runs.get(key(layer, property));
      if (run && !run.sample.settled) end = Math.max(end, run.start + lasts(run));
    }
    return end;
  }
  get size() {
    return this.#runs.size;
  }
  takeEvents() {
    const result = this.#events;
    this.#events = [];
    return result;
  }
  clear() {
    for (const run of this.#runs.values()) if (!run.sample.settled) report(this.#events, run, 'interrupted');
    this.#active = 0;
    this.#runs.clear();
  }
}
