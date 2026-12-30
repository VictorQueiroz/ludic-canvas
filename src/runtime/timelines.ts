import { Timelines, type TimelineCommand, type TimelineDescription, type TimelineEvent } from '../motion/timeline.ts';
import type { Color } from '../motion/spec.ts';

type Control<C> = C extends TimelineCommand ? Omit<C, 'timeline' | 'sequence'> : never;
export type TimelineControl = Control<Exclude<TimelineCommand, { type: 'create' }>>;
interface Live {
  targets: ReadonlySet<number>;
  listener: (phase: TimelineEvent['phase']) => void;
  last: number;
}

/** One root, one clock. Apply commands before both hit testing and drawing. */
export class TimelineRegistry {
  readonly #store = new Timelines();
  readonly #live = new Map<number, Live>();
  readonly #targets = new Map<number, Set<number>>();
  #pending: TimelineCommand[] = [];
  #sequence = 0;
  #next = 0;
  readonly reducedMotion: () => boolean;
  readonly #microtask: (callback: () => void) => void;
  constructor(reducedMotion: () => boolean, microtask: (callback: () => void) => void) {
    this.reducedMotion = reducedMotion;
    this.#microtask = microtask;
  }
  create(description: TimelineDescription, targets: ReadonlySet<number>, listener: Live['listener']) {
    const timeline = ++this.#next;
    const sequence = ++this.#sequence;
    this.#live.set(timeline, { targets, listener, last: sequence });
    for (const node of targets) {
      let ids = this.#targets.get(node);
      if (!ids) this.#targets.set(node, (ids = new Set()));
      ids.add(timeline);
    }
    this.#pending.push({ type: 'create', timeline, sequence, description });
    return timeline;
  }
  command(timeline: number, control: TimelineControl) {
    const live = this.#live.get(timeline);
    if (!live) return;
    // A pause or speed change must not swallow a completion waiting for its microtask.
    if (control.type !== 'pause' && control.type !== 'speed') live.last = ++this.#sequence;
    this.#pending.push({ ...control, timeline, sequence: live.last });
    if (control.type !== 'cancel') return;
    this.#live.delete(timeline);
    for (const node of live.targets) {
      const ids = this.#targets.get(node)!;
      ids.delete(timeline);
      if (!ids.size) this.#targets.delete(node);
    }
    live.listener('cancelled');
  }
  remove(node: number) {
    for (const id of this.#targets.get(node) ?? []) this.command(id, { type: 'cancel' });
  }
  begin(now: number) {
    if (!this.#pending.length && !this.#store.running()) return false;
    const commands = this.#pending;
    this.#pending = [];
    const applied = this.#store.apply(commands, now);
    const changed = this.#store.sample(now);
    for (const event of this.#store.takeEvents()) {
      if (event.phase === 'cancelled') continue;
      this.#microtask(() => {
        const live = this.#live.get(event.timeline);
        if (live?.last === event.sequence) live.listener(event.phase);
      });
    }
    return applied || changed;
  }
  values(node: number) {
    if (!this.#targets.has(node)) return;
    return {
      opacity: this.#store.presented(node, 'opacity') as number | undefined,
      translateX: this.#store.presented(node, 'translateX') as number | undefined,
      translateY: this.#store.presented(node, 'translateY') as number | undefined,
      scale: this.#store.presented(node, 'scaleX') as number | undefined,
      background: this.#store.presented(node, 'background') as Color | undefined,
    };
  }
}
