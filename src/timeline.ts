import { useInsertionEffect, useLayoutEffect, useMemo, useRef, type DependencyList } from 'react';
import { parseColor } from './platform/color.ts';
import { HostNode } from './runtime/nodes.ts';
import type { TimelineControl, TimelineRegistry } from './runtime/timelines.ts';
import type { NodeHandle, ViewStyle } from './runtime/types.ts';
import type { AnimationSpec, Color } from './motion/spec.ts';
import { animationScale, motionDefaults, resolveSpec, type SpecContext } from './runtime/motion/transition-spec.ts';
import { sample } from './motion/sample.ts';
import { kindOf } from './motion/values.ts';
import { resolveTimeline } from './motion/timeline.ts';
import type { TimelineDescription, TimelinePosition, TimelineTrack, ResolvedTrack } from './motion/timeline.ts';
/** A node to animate: its handle or a ref to it. */
export type TimelineTarget = NodeHandle | { readonly current: NodeHandle | null };

/**
 * How a value moves in a step: to a value (from where the node is), between two values, or
 * `{from, to}` with either left out. `to` defaults to the node's own style value and `from` to
 * where the timeline left the node, or its style value.
 */
export type TimelineChannel<V> = V | readonly [from: V, to: V] | { readonly from?: V; readonly to?: V };

/**
 * The properties a step animates, in the node's units: its own opacity, points, its uniform scale.
 * Each transform component is a property of its own, so steps that move different
 * components of one node overlap without overwriting each other.
 */
export interface TimelineValues {
  opacity?: TimelineChannel<number>;
  translateX?: TimelineChannel<number>;
  translateY?: TimelineChannel<number>;
  /** Uniform scale about the center. */
  scale?: TimelineChannel<number>;
  /** Needs the node to have a plain background color. */
  background?: TimelineChannel<string>;
}

/** One node's part of a step; `spec` replaces the step's. */
export interface TimelineStepTarget {
  target: TimelineTarget;
  values: TimelineValues;
  spec?: AnimationSpec;
}

/**
 * Where an item starts and its name. A number is an offset from where it would start by default:
 * after the previous item in a sequence, with the group in `parallel`, one interval after the
 * previous one in `stagger`. A position anchors it to a label's or the previous item's start or
 * end instead (see `TimelinePosition`).
 */
export interface TimelinePlacement {
  at?: number | TimelinePosition;
  /** Names the item's start and end, for other items' positions and `seek`. */
  label?: string;
}

export type TimelineItem =
  | (TimelinePlacement & { kind: 'step'; targets: readonly TimelineStepTarget[]; spec?: AnimationSpec })
  | (TimelinePlacement & { kind: 'sequence' | 'parallel'; children: readonly TimelineItem[] })
  | (TimelinePlacement & { kind: 'stagger'; interval: number; children: readonly TimelineItem[] });

/** The spec of a step that gives none: the platform's duration and curve. */
const platformSpec: AnimationSpec = { type: 'timing', duration: 'platform', curve: 'platform' };

/** A step: every target moves at once, each with its spec or the step's. */
export function step(
  targets: TimelineStepTarget | readonly TimelineStepTarget[],
  spec?: AnimationSpec,
  placement: TimelinePlacement = {},
): TimelineItem {
  return {
    kind: 'step',
    targets: Array.isArray(targets) ? targets : [targets as TimelineStepTarget],
    ...(spec ? { spec } : {}),
    ...placement,
  };
}

/** A step for one node. */
export const animate = (
  target: TimelineTarget,
  values: TimelineValues,
  spec?: AnimationSpec,
  placement?: TimelinePlacement,
): TimelineItem => step({ target, values }, spec, placement);

/** Items one after another; it ends when the last one that ends does. */
export const sequence = (children: readonly TimelineItem[], placement: TimelinePlacement = {}): TimelineItem => ({
  kind: 'sequence',
  children,
  ...placement,
});

/** Items together. */
export const parallel = (children: readonly TimelineItem[], placement: TimelinePlacement = {}): TimelineItem => ({
  kind: 'parallel',
  children,
  ...placement,
});

/** Items each `interval` milliseconds after the previous one. */
export const stagger = (
  interval: number,
  children: readonly TimelineItem[],
  placement: TimelinePlacement = {},
): TimelineItem => ({ kind: 'stagger', interval, children, ...placement });

/** A named moment with no length, where it stands in its group. */
export const label = (name: string, placement: TimelinePlacement = {}): TimelineItem => ({
  kind: 'sequence',
  children: [],
  ...placement,
  label: name,
});

function nodeOf(target: TimelineTarget): HostNode {
  const handle = 'current' in target ? target.current : target;
  if (!(handle instanceof HostNode) || handle.unmounted || !handle.parent)
    throw new Error('A timeline target is not a mounted node');
  return handle;
}

// A later declaration can start earlier, and an interruption need not wait for a track's endpoint.
// Only a spring's duration depends on its starting displacement. Recompute placements if it changes.
function resolveStarts(description: TimelineDescription, implicit: Map<TimelineTrack, TimelineTrack['from']>) {
  let resolved = resolveTimeline(description);
  for (let pass = 0; pass <= implicit.size; pass++) {
    const previous = new Map<string, ResolvedTrack>();
    let springChanged = false;
    for (const placed of [...resolved.tracks].sort((a, b) => a.start - b.start)) {
      const { track, start } = placed;
      const key = track.layer + ':' + track.property;
      const prior = previous.get(key);
      previous.set(key, placed);
      const initial = implicit.get(track);
      if (initial === undefined || !Number.isFinite(start)) continue;
      const from = prior
        ? sample(
            prior.track.spec,
            prior.track.from,
            prior.track.to,
            start >= prior.start + prior.duration ? prior.duration : start - prior.start,
          ).value
        : initial;
      if (track.spec.type === 'spring' && track.from !== from) springChanged = true;
      track.from = from;
    }
    if (!springChanged) return resolved.labels;
    const next = resolveTimeline(description);
    if (
      next.tracks.every(
        (track, i) => track.start === resolved.tracks[i]!.start && track.duration === resolved.tracks[i]!.duration,
      )
    )
      return next.labels;
    resolved = next;
  }
  throw new Error('Timeline placement depends cyclically on spring duration; provide explicit starts');
}

interface NodeState {
  opacity: number;
  translateX: number;
  translateY: number;
  scale: number;
  background?: Color;
}

function resting(node: HostNode): NodeState {
  const style: ViewStyle = node.props.style ?? {};
  const sampleStyle = (value: ViewStyle['opacity'], fallback: number) =>
    typeof value === 'number' ? value : (value?.value ?? fallback);
  return {
    opacity: sampleStyle(style.opacity, 1),
    translateX: sampleStyle(style.translateX, 0),
    translateY: sampleStyle(style.translateY, 0),
    scale: sampleStyle(style.scale, 1),
    background: typeof style.background === 'string' ? parseColor(style.background) : undefined,
  };
}

function ends<V>(channel: TimelineChannel<V>, current: V, rest: V): [V, V] {
  if (Array.isArray(channel)) return [channel[0] as V, channel[1] as V];
  if (typeof channel === 'object' && channel !== null) {
    const { from, to } = channel as { from?: V; to?: V };
    return [from ?? current, to ?? rest];
  }
  return [current, channel as V];
}

const position = (at: TimelinePlacement['at']): TimelinePosition | undefined =>
  at === undefined ? undefined : typeof at === 'number' ? { offset: at } : at;

// Resolve host values once, before calculating relative placements and implicit
// starts. The root's sampler can then run timelines with different preferences.
function configure(item: TimelineDescription, settings: SpecContext) {
  const { defaults, scale } = settings;
  if (item.at?.offset !== undefined) item.at = { ...item.at, offset: item.at.offset * scale };
  if (item.type !== 'step') {
    if (item.type === 'stagger') item.interval *= scale;
    for (const child of item.children) configure(child, settings);
    return;
  }
  for (const track of item.tracks) {
    const moves = track.property !== 'opacity' && track.property !== 'background';
    const spec = resolveSpec(track.spec, settings, moves);
    if (!spec) {
      track.spec = { type: 'timing', duration: 0 };
      continue;
    }
    const curve = { cubicBezier: [...defaults.curve] as const };
    if (spec.type === 'timing')
      track.spec = {
        ...spec,
        duration: spec.duration === 'platform' ? defaults.duration : spec.duration,
        ...(spec.curve === 'platform' ? { curve } : {}),
      };
    else if (spec.type === 'spring' && !('mass' in spec))
      track.spec = {
        ...spec,
        response: spec.response ?? defaults.spring.response,
        dampingFraction: spec.dampingFraction ?? defaults.spring.dampingFraction,
      };
    else if (spec.type === 'keyframes')
      track.spec = {
        ...spec,
        frames: spec.frames.map((frame) => (frame.curve === 'platform' ? { ...frame, curve } : frame)),
      };
    else track.spec = spec;
  }
}

/** Compile the description and verify all targets belong to the same root. */
function compile(item: TimelineItem): {
  description: TimelineDescription;
  registry: TimelineRegistry;
  targets: Set<HostNode>;
  labels: Set<string>;
} {
  let registry: TimelineRegistry | undefined;
  const targets = new Set<HostNode>();
  const implicit = new Map<TimelineTrack, TimelineTrack['from']>();
  const walk = (item: TimelineItem): TimelineDescription => {
    const placed = {
      ...(item.at !== undefined ? { at: position(item.at)! } : {}),
      ...(item.label !== undefined ? { label: item.label } : {}),
    };
    if (item.kind !== 'step') {
      const children = item.children.map(walk);
      return item.kind === 'stagger'
        ? { type: 'stagger', interval: item.interval, children, ...placed }
        : { type: item.kind, children, ...placed };
    }
    const tracks: TimelineTrack[] = [];
    const add = (channel: TimelineChannel<number | string>, track: TimelineTrack) => {
      if (
        track.spec.type === 'keyframes' &&
        track.spec.frames.some((frame) => kindOf(frame.value) !== kindOf(track.from))
      )
        throw new Error('A timeline keyframe must have the same kind as its channel');
      if (!Array.isArray(channel) && !(typeof channel === 'object' && 'from' in channel && channel.from !== undefined))
        implicit.set(track, track.from);
      tracks.push(track);
    };
    for (const entry of item.targets) {
      const node = nodeOf(entry.target);
      if (!node.ctx.timelines || (registry && registry !== node.ctx.timelines))
        throw new Error('All timeline targets must share a root');
      registry = node.ctx.timelines;
      const spec = entry.spec ?? item.spec ?? platformSpec;
      const rest = resting(node);
      targets.add(node);
      const current = registry.current(node);
      const values = entry.values;
      if (values.opacity !== undefined) {
        const [from, to] = ends(values.opacity, current?.opacity ?? rest.opacity, rest.opacity);
        add(values.opacity, { layer: node.id, property: 'opacity', from, to, spec });
      }
      for (const channel of ['translateX', 'translateY', 'scale'] as const) {
        const value = values[channel];
        if (value === undefined) continue;
        const [from, to] = ends(value, current?.[channel] ?? rest[channel], rest[channel]);
        add(value, { layer: node.id, property: channel === 'scale' ? 'scaleX' : channel, from, to, spec });
      }
      if (values.background !== undefined) {
        if (!rest.background) throw new Error('A timeline background needs a solid background color');
        const color = (value: string | undefined) => (value === undefined ? undefined : parseColor(value));
        const [from, to] = ends(values.background as TimelineChannel<string | undefined>, undefined, undefined).map(
          color,
        );
        add(values.background, {
          layer: node.id,
          property: 'background',
          from: from ?? current?.background ?? rest.background,
          to: to ?? rest.background,
          spec,
        });
      }
    }
    return { type: 'step', tracks, ...placed };
  };
  const description = walk(item);
  if (!registry) throw new Error('A timeline needs at least one mounted node');
  const motion = registry.motion();
  configure(description, {
    defaults: motionDefaults(motion),
    scale: motion ? animationScale(motion) : 1,
    reducedMotion: registry.reducedMotion(),
  });
  return { description, registry, targets, labels: new Set(resolveStarts(description, implicit).keys()) };
}

/** An imperative handle on a timeline, as Web Animations' `Animation`. */
export interface TimelineHandle {
  /** Runs the timeline in its direction; at its end, from its start again. */
  play(): void;
  pause(): void;
  /** Turns the timeline's direction and plays it: an entrance played back is its exit. */
  reverse(): void;
  /** Moves to a time (milliseconds) or a label's start, playing or paused as it was. */
  seek(to: number | string): void;
  /** How fast it runs: 2 is twice as fast. */
  speed(rate: number): void;
  /** Removes it: its nodes show their own values again. */
  cancel(): void;
  /** Resolves true when the timeline reaches its end (or its start, reversed), false when cancelled. */
  readonly finished: Promise<boolean>;
  /** 1 forward, -1 reversed. */
  readonly direction: 1 | -1;
}

class TimelineController implements TimelineHandle {
  #registry: TimelineRegistry | undefined;
  #id: number | undefined;
  #queue: TimelineControl[] = [];
  #direction: 1 | -1 = 1;
  #labels = new Set<string>();
  #cancelled = false;
  #resolve: (finished: boolean) => void = () => {};
  #settled = false;
  #finished: Promise<boolean> = this.#promise();
  onFinished: ((direction: 1 | -1) => void) | undefined;

  #promise() {
    this.#settled = false;
    return new Promise<boolean>((resolve) => (this.#resolve = resolve));
  }
  #settle(finished: boolean) {
    if (this.#settled) return;
    this.#settled = true;
    this.#resolve(finished);
  }

  get finished() {
    return this.#finished;
  }
  get direction() {
    return this.#direction;
  }

  /** Compiles and starts a timeline, paused at its start; replaces the one it had. */
  attach(item: TimelineItem) {
    if (this.#cancelled) return;
    const { description, registry, targets, labels } = compile(item);
    // Validate references before acquiring any target, rather than silently dropping an invalid command.
    this.#labels = labels;
    this.#registry = registry;
    this.#direction = 1;
    if (this.#settled) this.#finished = this.#promise();
    this.#id = registry.create(description, targets, (phase) => {
      if (phase === 'finished') {
        this.#settle(true);
        this.onFinished?.(this.#direction);
      } else {
        this.#id = undefined;
        this.#registry = undefined;
        this.#cancelled = true;
        this.#settle(false);
      }
    });
    try {
      for (const control of this.#queue.splice(0)) this.#send(control);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  // Strict effect replay and hidden subtrees detach layout effects without disposing the handle.
  detach() {
    if (this.#id === undefined) return;
    this.#registry!.command(this.#id, { type: 'cancel' });
    this.#cancelled = false;
  }

  dispose() {
    this.detach();
    this.#cancelled = true;
    this.#queue = [];
    this.#settle(false);
    this.onFinished = undefined;
  }

  #send(control: TimelineControl) {
    if (this.#cancelled) return;
    if (this.#id === undefined) {
      if (this.#settled && control.type !== 'cancel') this.#finished = this.#promise();
      this.#queue.push(control);
      return;
    }
    if (control.type === 'seek' && 'label' in control && !this.#labels.has(control.label))
      throw new Error('Unknown timeline label ' + control.label);
    if (control.type !== 'pause' && control.type !== 'speed' && control.type !== 'cancel' && this.#settled)
      this.#finished = this.#promise();
    if (control.type === 'reverse') this.#direction = this.#direction > 0 ? -1 : 1;
    this.#registry!.command(this.#id, control);
  }

  play() {
    this.#send({ type: 'play' });
  }
  pause() {
    this.#send({ type: 'pause' });
  }
  reverse() {
    this.#send({ type: 'reverse' });
  }
  seek(to: number | string) {
    if (typeof to === 'number' && !Number.isFinite(to)) throw new Error('A timeline seeks to a finite time');
    this.#send(typeof to === 'string' ? { type: 'seek', label: to } : { type: 'seek', time: to });
  }
  speed(rate: number) {
    if (!(rate > 0) || !Number.isFinite(rate)) throw new Error('A timeline speed is positive');
    this.#send({ type: 'speed', speed: rate });
  }
  cancel() {
    // Cancellation is terminal even before attachment or while layout effects are suspended.
    this.dispose();
  }
}

/** Starts a timeline over mounted nodes, paused at its start. */
export function createTimeline(item: TimelineItem): TimelineHandle {
  const controller = new TimelineController();
  controller.attach(item);
  return controller;
}

export interface TimelineOptions {
  /**
   * Ties the timeline to state: becoming true plays it forward, becoming false plays it back to
   * its start, from wherever it is. True when the timeline is built plays it from its start. Leave
   * it out to drive the timeline through its handle alone.
   */
  active?: boolean;
  /** The timeline reached its end (1) or, reversed, its start (-1). */
  onFinished?: (direction: 1 | -1) => void;
}

/**
 * A timeline over this component's nodes, built after they mount and rebuilt when `deps` change
 * (paused at its start, or playing when `active`). It is cancelled when the component unmounts.
 */
export function useTimeline(
  build: () => TimelineItem,
  deps: DependencyList,
  options: TimelineOptions = {},
): TimelineHandle {
  // React runs child layout effects first. Give the replacement its own queue before
  // commit, so cleanup of the previous timeline cannot cancel the new commands.
  const controller = useMemo(() => new TimelineController(), deps);
  // Insertion cleanup only runs for removal/replacement, not layout-effect replay.
  useInsertionEffect(() => () => controller.dispose(), [controller]);
  const previous = useRef(options.active);
  useLayoutEffect(() => {
    controller.onFinished = options.onFinished;
  });
  useLayoutEffect(() => {
    controller.attach(build());
    previous.current = options.active;
    if (options.active) controller.play();
    return () => controller.detach();
  }, [controller]);
  useLayoutEffect(() => {
    const was = previous.current;
    previous.current = options.active;
    if (options.active === undefined || options.active === was) return;
    if (options.active) {
      if (controller.direction < 0) controller.reverse();
      else controller.play();
    } else if (controller.direction > 0) controller.reverse();
  }, [controller, options.active]);
  return controller;
}
