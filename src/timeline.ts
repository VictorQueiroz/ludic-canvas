import { useLayoutEffect, useMemo, useRef, type DependencyList } from 'react';
import { parseColor } from './platform/color.ts';
import { HostNode } from './runtime/nodes.ts';
import type { TimelineControl, TimelineRegistry } from './runtime/timelines.ts';
import type { NodeHandle, ViewStyle } from './runtime/types.ts';
import type { AnimationSpec, Color } from './motion/spec.ts';
import { sample } from './motion/sample.ts';
import { kindOf } from './motion/values.ts';
import { resolveTimeline } from './motion/timeline.ts';
import type { TimelineDescription, TimelinePosition, TimelineTrack } from './motion/timeline.ts';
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
  if (!(handle instanceof HostNode) || handle.destroyed || !handle.parent)
    throw new Error('A timeline target is not a mounted node');
  return handle;
}

// A keyframe can author its own endpoint; an odd autoreverse repeat returns to the start.
function endpoint<V extends number | Color>(spec: AnimationSpec, from: V, to: V): V {
  if (spec.type === 'keyframes' && spec.frames.some((frame) => kindOf(frame.value) !== kindOf(from)))
    throw new Error('A timeline keyframe must have the same kind as its channel');
  if (spec.repeat === 'forever' || (spec.speed ?? 1) <= 0) return to;
  if (spec.type === 'keyframes' || spec.type === 'decay' || (spec.autoreverse && spec.repeat)) {
    const { duration } = resolveTimeline({
      type: 'step',
      tracks: [{ layer: 0, property: typeof from === 'number' ? 'opacity' : 'background', spec, from, to }],
    });
    return Number.isFinite(duration) ? (sample(spec, from, to, duration).value as V) : to;
  }
  return to;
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
  return {
    opacity: style.opacity ?? 1,
    translateX: style.translateX ?? 0,
    translateY: style.translateY ?? 0,
    scale: style.scale ?? 1,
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

/** Compile the description and verify all targets belong to the same root. */
function compile(item: TimelineItem): {
  description: TimelineDescription;
  registry: TimelineRegistry;
  targets: Set<number>;
} {
  let registry: TimelineRegistry | undefined;
  const states = new Map<number, NodeState>();
  const state = (node: HostNode) => {
    let current = states.get(node.id);
    if (!current) {
      current = resting(node);
      const presented = node.ctx.timelines?.values(node.id);
      if (presented) {
        current.opacity = presented.opacity ?? current.opacity;
        current.translateX = presented.translateX ?? current.translateX;
        current.translateY = presented.translateY ?? current.translateY;
        current.scale = presented.scale ?? current.scale;
        current.background = presented.background ?? current.background;
      }
      states.set(node.id, current);
    }
    return current;
  };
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
    for (const entry of item.targets) {
      const node = nodeOf(entry.target);
      if (!node.ctx.timelines || (registry && registry !== node.ctx.timelines))
        throw new Error('All timeline targets must share a root');
      registry = node.ctx.timelines;
      const spec = entry.spec ?? item.spec ?? platformSpec;
      const rest = resting(node);
      const current = state(node);
      const values = entry.values;
      if (values.opacity !== undefined) {
        const [from, to] = ends(values.opacity, current.opacity, rest.opacity);
        tracks.push({ layer: node.id, property: 'opacity', from, to, spec });
        current.opacity = endpoint(spec, from, to);
      }
      const moves =
        registry.reducedMotion() && spec.reducedMotion !== 'keep' ? { type: 'timing' as const, duration: 0 } : spec;
      for (const channel of ['translateX', 'translateY', 'scale'] as const) {
        const value = values[channel];
        if (value === undefined) continue;
        const [from, to] = ends(value, current[channel], rest[channel]);
        tracks.push({ layer: node.id, property: channel === 'scale' ? 'scaleX' : channel, from, to, spec: moves });
        current[channel] = endpoint(moves, from, to);
      }
      if (values.background !== undefined) {
        if (!rest.background) throw new Error('A timeline background needs a solid background color');
        const color = (value: string | undefined) => (value === undefined ? undefined : parseColor(value));
        const [from, to] = ends(values.background as TimelineChannel<string | undefined>, undefined, undefined).map(
          color,
        );
        const start = from ?? current.background;
        const end = to ?? rest.background;
        if (!start || !end) throw new Error('A timeline animates the background of a node without one');
        tracks.push({ layer: node.id, property: 'background', from: start, to: end, spec });
        current.background = endpoint(spec, start, end);
      }
    }
    return { type: 'step', tracks, ...placed };
  };
  const description = walk(item);
  if (!registry) throw new Error('A timeline needs at least one mounted node');
  return { description, registry, targets: new Set(states.keys()) };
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
    this.detach();
    const { description, registry, targets } = compile(item);
    // Validate references before acquiring any target, rather than silently dropping an invalid command.
    this.#labels = new Set(resolveTimeline(description).labels.keys());
    this.#registry = registry;
    this.#direction = 1;
    this.#cancelled = false;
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
    for (const control of this.#queue.splice(0)) this.#send(control);
  }

  detach() {
    if (this.#id !== undefined) this.#registry!.command(this.#id, { type: 'cancel' });
  }

  #send(control: TimelineControl) {
    if (this.#cancelled) return;
    if (this.#id === undefined) {
      this.#queue.push(control);
      return;
    }
    if (control.type === 'seek' && 'label' in control && !this.#labels.has(control.label))
      throw new Error('Unknown timeline label ' + control.label);
    if (control.type !== 'pause' && control.type !== 'speed' && this.#settled) this.#finished = this.#promise();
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
    this.#queue = [];
    this.detach();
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
  const controller = useMemo(() => new TimelineController(), []);
  const previous = useRef(options.active);
  useLayoutEffect(() => {
    controller.onFinished = options.onFinished;
  });
  useLayoutEffect(() => {
    controller.attach(build());
    previous.current = options.active;
    if (options.active) controller.play();
    return () => controller.detach();
  }, deps);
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
