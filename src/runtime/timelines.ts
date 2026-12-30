import type { RenderContext } from '../platform/contracts.ts';
import type { PlatformMotion } from './types.ts';
import type { LayerSpace } from './presence/origin.ts';
import type { HostNode } from './nodes.ts';
import { Timelines, type TimelineCommand, type TimelineDescription, type TimelineEvent } from '../motion/timeline.ts';
import type { Color } from '../motion/spec.ts';

type Control<C> = C extends TimelineCommand ? Omit<C, 'timeline' | 'sequence'> : never;
export type TimelineControl = Control<Exclude<TimelineCommand, { type: 'create' }>>;
interface Live {
  description: TimelineDescription;
  targets: ReadonlySet<HostNode>;
  listener: (phase: TimelineEvent['phase']) => void;
  last: number;
  completed?: number;
  deferred?: TimelineEvent;
}

// The local painter clamps uniform scale at zero. Independent host axes allow
// reflections, so delegate scale only when every sample stays nonnegative.
function canDelegateScale(item: TimelineDescription): boolean {
  if (item.type !== 'step') return item.children.every(canDelegateScale);
  return item.tracks.every(({ property, from, to, spec }) => {
    if (property !== 'scaleX') return true;
    if (typeof from !== 'number' || from < 0 || typeof to !== 'number' || to < 0 || spec.type !== 'timing')
      return false;
    const curve = spec.curve;
    if (!curve || curve === 'linear') return true;
    if (curve === 'platform') return false;
    if ('steps' in curve) return true;
    const [, a, , b] = curve.cubicBezier;
    return a >= 0 && a <= 1 && b >= 0 && b <= 1;
  });
}

// The public scale channel is uniform. Layer records carry two independent axes.
function inLayerUnits(item: TimelineDescription, length: number): TimelineDescription {
  if (item.type !== 'step') return { ...item, children: item.children.map((child) => inLayerUnits(child, length)) };
  return {
    ...item,
    tracks: item.tracks.flatMap((track) => {
      const value = { ...track, units: { length, alpha: 1 } };
      return track.property === 'scaleX' ? [value, { ...value, property: 'scaleY' as const }] : [value];
    }),
  };
}

/** Keep all timelines of a root on the same clock, including overlapping targets. */
export class TimelineRegistry {
  readonly #store = new Timelines();
  readonly #live = new Map<number, Live>();
  readonly #targets = new Map<HostNode, Set<number>>();
  #pending: TimelineCommand[] = [];
  #host = false;
  #dpr = 1;
  // Accepted controls also seed a dormant local clock for fallback and implicit starts.
  readonly #submitted = new Map<number, number>();
  #retire: TimelineCommand[] = [];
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
  enableHost() {
    this.#host = true;
  }
  holds(node: HostNode) {
    return this.#host && this.#targets.has(node);
  }
  create(description: TimelineDescription, targets: ReadonlySet<HostNode>, listener: Live['listener']) {
    const timeline = ++this.#next;
    const sequence = ++this.#sequence;
    this.#live.set(timeline, { description, targets, listener, last: sequence });
    for (const node of targets) {
      if (this.#host) node.repaint();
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
    if (this.#host && this.#submitted.has(timeline)) this.#capture(timeline, live);
    this.#live.delete(timeline);
    for (const node of live.targets) {
      node.repaint();
      const ids = this.#targets.get(node)!;
      ids.delete(timeline);
      if (!ids.size) this.#targets.delete(node);
    }
    live.listener('cancelled');
  }
  #layers = new WeakMap<HostNode, LayerSpace>();
  trackLayer(node: HostNode, space: LayerSpace) {
    if (this.holds(node)) this.#layers.set(node, space);
  }
  // Insertion-effect cleanup can cancel a timeline before host removal.
  // Also snapshot siblings: withdrawing one target cancels the entire group.
  // Only removals before the next frame may consume the last presentation.
  #withdrawnAt?: number;
  #withdrawn?: WeakMap<HostNode, ReturnType<TimelineRegistry['values']>>;
  #owners?: Map<string, number>;
  // Last created wins, just like Timelines.#refresh. Compute only when a
  // submitted clock is cancelled. An unsubmitted replacement cannot own
  // any of the pixels currently displayed by the host.
  #ownersAtWithdrawal() {
    const owners = new Map<string, number>();
    const visit = (id: number, item: TimelineDescription) => {
      if (item.type === 'step') {
        for (const { layer, property } of item.tracks) owners.set(layer + ':' + property, id);
      } else for (const child of item.children) visit(id, child);
    };
    for (const [id, live] of this.#live) if (this.#submitted.has(id)) visit(id, live.description);
    return owners;
  }
  #capture(id: number, live: Live) {
    const owners = (this.#owners ??= this.#ownersAtWithdrawal());
    const snapshots = (this.#withdrawn ??= new WeakMap());
    const first = live.targets.values().next().value;
    if (first) {
      const now = first.ctx.scheduler!.now();
      if (now !== this.#withdrawnAt) this.#store.sample(now);
      this.#withdrawnAt = now;
    }
    for (const target of live.targets) {
      const sample = this.#values(target);
      if (!sample) continue;
      // Independent controllers can withdraw on different ticks, before
      // the next surface submit. Freeze only this clock's visible channels.
      const previous = snapshots.get(target);
      for (const key of ['translateX', 'translateY', 'opacity', 'scale', 'background'] as const) {
        const property = key === 'scale' ? 'scaleX' : key;
        if (owners.get(target.id + ':' + property) !== id) Object.assign(sample, { [key]: previous?.[key] });
      }
      snapshots.set(target, sample);
      const layer = this.#layers.get(target);
      if (!layer) continue;
      // Descendant exits can be committed before or after their ancestor's
      // clock is withdrawn. Both retain this same submitted coordinate space.
      const { props, dpr } = layer;
      layer.props = {
        ...props,
        translateX: sample.translateX === undefined ? props.translateX : sample.translateX * dpr,
        translateY: sample.translateY === undefined ? props.translateY : sample.translateY * dpr,
        scaleX: sample.scale ?? props.scaleX,
        scaleY: sample.scale ?? props.scaleY,
      };
    }
  }
  remove(node: HostNode) {
    const ids = this.#targets.get(node);
    if (ids) for (const id of ids) this.command(id, { type: 'cancel' });
    return this.#withdrawn?.get(node);
  }
  busy() {
    return this.#pending.length > 0 || this.#retire.length > 0 || (!this.#host && this.#store.running());
  }
  // Flattened ancestor transforms alter layer units. A layer sidecar fixes its
  // units at creation, so switch the whole root back rather than drift or restart.
  #eligible(dpr: number) {
    if (this.#submitted.size && this.#dpr !== dpr) return false;
    for (const command of this.#pending)
      if (command.type === 'create' && !canDelegateScale(command.description)) return false;
    for (const node of this.#targets.keys()) {
      const style = node.props.style;
      if (
        node.type === 'line' ||
        node.id > 0xffffff ||
        node.props.disabled ||
        style?.breathe ||
        [style, node.props.hoverStyle, node.props.pressStyle].some(
          (state) => state?.scaleX !== undefined || state?.scaleY !== undefined,
        )
      )
        return false;
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (this.#targets.has(parent)) continue;
        const p = parent.props;
        if (
          parent.phase ||
          p.disabled ||
          (p.style?.opacity ?? 1) !== 1 ||
          (p.style?.scale ?? 1) !== 1 ||
          p.style?.scaleX !== undefined ||
          p.style?.scaleY !== undefined ||
          p.style?.breathe ||
          p.enter ||
          p.transition ||
          p.hoverStyle ||
          p.pressStyle
        )
          return false;
      }
    }
    return true;
  }
  begin(now: number, dpr: number) {
    let fallback = false;
    if (this.#host) {
      if (this.#eligible(dpr)) {
        this.#dpr = dpr;
        return;
      }
      this.#host = false;
      this.#layers = new WeakMap();
      fallback = true;
      for (const timeline of this.#submitted.keys())
        this.#retire.push({ type: 'cancel', timeline, sequence: ++this.#sequence });
      this.#submitted.clear();
      for (const live of this.#live.values()) if (live.deferred) this.#report(live.deferred, false);
      for (const node of this.#targets.keys()) node.repaint();
    }
    if (!fallback && !this.busy()) return;
    const commands = this.#pending;
    this.#pending = [];
    const applied = this.#store.apply(commands, now);
    const changed = this.#store.sample(now);
    for (const event of this.#store.takeEvents()) {
      if (event.phase === 'cancelled') continue;
      this.#report(event, false);
    }
    // Invalidate the target paths, not the entire scene. Stable siblings and
    // paused timelines remain eligible for portable command replay.
    if (applied || changed) for (const node of this.#targets.keys()) node.repaint();
  }
  #report(event: TimelineEvent, host: boolean) {
    const { timeline, sequence, phase } = event;
    this.#microtask(() => {
      const live = this.#live.get(timeline);
      if (
        host !== this.#host ||
        !live ||
        live.last !== sequence ||
        (host && this.#submitted.get(timeline) !== sequence)
      )
        return;
      if (phase === 'cancelled') this.command(timeline, { type: 'cancel' });
      else if (phase === 'finished' && live.completed !== sequence) {
        live.completed = sequence;
        live.listener(phase);
      }
    });
  }
  event(event: TimelineEvent) {
    if (this.#host && Number.isFinite(event.time)) this.#report(event, true);
  }

  #clearWithdrawals() {
    this.#owners = undefined;
    this.#withdrawnAt = undefined;
    this.#withdrawn = undefined;
  }
  // Only retire commands after end() succeeds. A rejected surface submit
  // invalidates the draw cache and must resend the identical control sequence.
  stage(batch: RenderContext, now: number) {
    const queue = this.#host ? this.#pending : this.#retire;
    if (!queue.length) {
      if (this.#withdrawn) return () => this.#clearWithdrawals();
      return;
    }
    const commands = queue.slice();
    for (const command of commands) {
      batch.timeline!(
        command.type === 'create' ? { ...command, description: inLayerUnits(command.description, this.#dpr) } : command,
      );
    }
    return () => {
      this.#clearWithdrawals();
      queue.splice(0, commands.length);
      if (!this.#host) return;
      this.#store.apply(commands, now);
      // Reading an implicit start may have crossed a terminal point before a
      // host report arrived. Preserve it only for a future clock handoff.
      for (const event of this.#store.takeEvents()) {
        const live = this.#live.get(event.timeline);
        if (live && event.phase === 'finished') live.deferred = event;
      }
      for (const command of commands) {
        if (command.type === 'cancel') this.#submitted.delete(command.timeline);
        else this.#submitted.set(command.timeline, command.sequence);
      }
    };
  }
  // An implicit start must see the previous presentation, not the model. Read
  // the dormant clock only when a control compiles a new track, never per paint.
  current(node: HostNode) {
    if (this.#host && this.#targets.has(node)) this.#store.sample(node.ctx.scheduler!.now());
    return this.#values(node);
  }
  values(node: HostNode) {
    if (!this.#host) return this.#values(node);
  }
  #values(node: HostNode) {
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
