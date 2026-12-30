import type { PlatformMotion } from './types.ts';
import type { HostNode } from './nodes.ts';
import { Timelines, type TimelineCommand, type TimelineDescription, type TimelineEvent } from '../motion/timeline.ts';
import type { Color } from '../motion/spec.ts';

type Control<C> = C extends TimelineCommand ? Omit<C, 'timeline' | 'sequence'> : never;
export type TimelineControl = Control<Exclude<TimelineCommand, { type: 'create' }>>;
interface Live {
  targets: ReadonlySet<HostNode>;
  listener: (phase: TimelineEvent['phase']) => void;
  last: number;
}

/** One root, one clock. Apply commands before both hit testing and drawing. */
export class TimelineRegistry {
  readonly #store = new Timelines();
  readonly #live = new Map<number, Live>();
  readonly #targets = new Map<HostNode, Set<number>>();
  #pending: TimelineCommand[] = [];
  #sequence = 0;
  #next = 0;
  readonly reducedMotion: () => boolean;
  readonly motion: () => PlatformMotion | undefined;
  readonly #microtask: (callback: () => void) => void;
  constructor(
    reducedMotion: () => boolean,
    motion: () => PlatformMotion | undefined,
    microtask: (callback: () => void) => void,
  ) {
    this.reducedMotion = reducedMotion;
    this.motion = motion;
    this.#microtask = microtask;
  }
  create(description: TimelineDescription, targets: ReadonlySet<HostNode>, listener: Live['listener']) {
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
      node.repaint();
      const ids = this.#targets.get(node)!;
      ids.delete(timeline);
      if (!ids.size) this.#targets.delete(node);
    }
    live.listener('cancelled');
  }
  remove(node: HostNode) {
    for (const id of this.#targets.get(node) ?? []) this.command(id, { type: 'cancel' });
  }
  busy() {
    return this.#pending.length > 0 || this.#store.running();
  }
  begin(now: number) {
    if (!this.busy()) return;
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
    // Invalidate the target paths, not the entire scene. Stable siblings and
    // paused timelines remain eligible for portable command replay.
    if (applied || changed) for (const node of this.#targets.keys()) node.repaint();
  }
  values(node: HostNode) {
    if (!this.#targets.has(node)) return;
    return {
      opacity: this.#store.presented(node.id, 'opacity') as number | undefined,
      translateX: this.#store.presented(node.id, 'translateX') as number | undefined,
      translateY: this.#store.presented(node.id, 'translateY') as number | undefined,
      scale: this.#store.presented(node.id, 'scaleX') as number | undefined,
      background: this.#store.presented(node.id, 'background') as Color | undefined,
    };
  }
}
