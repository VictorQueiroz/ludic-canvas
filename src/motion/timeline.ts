// Resolve sequences, parallel groups and staggers on a single controllable clock.
import { defaultMotion, type AnimationSpec, type MotionDefaults, type MotionValue } from './spec.ts';
import { activeDuration, sampleOnClock, type VectorSpec } from './sample.ts';
import { kindOf, settleThresholds, toVector } from './values.ts';

/** A layer property a track animates; the engine's `motion::Property`. */
export type TimelineProperty =
  | 'opacity'
  | 'transform'
  | 'cornerRadius'
  | 'background'
  | 'translateX'
  | 'translateY'
  | 'scaleX'
  | 'scaleY'
  | 'rotation'
  | 'anchorX'
  | 'anchorY';

/**
 * One property of one layer moving from `from` to `to` with `spec`. Values are in the node's own
 * units (points, its own opacity, its scale), in which settle thresholds and durations are
 * measured; `units.length` (device pixels per point) and `units.alpha` (the opacity its parents
 * multiply in) turn them into layer record units when the compositor presents them.
 */
export interface TimelineTrack {
  layer: number;
  property: TimelineProperty;
  from: MotionValue;
  to: MotionValue;
  spec: AnimationSpec;
  units?: { length?: number; alpha?: number };
}

/**
 * Where a node starts: by default after the previous sibling in a sequence, with the group in a
 * parallel group, and `interval` after the previous one in a stagger. `edge` anchors it to the
 * previous sibling's start or end instead (the group's start for the first child), and `label`
 * to that label's start or end. `offset` (milliseconds, negative to overlap) is added to either.
 */
export interface TimelinePosition {
  label?: string;
  edge?: 'start' | 'end';
  offset?: number;
}

interface Placed {
  at?: TimelinePosition;
  /** Names the node's start and end, for positions and `seek`. */
  label?: string;
}

export type TimelineDescription =
  | (Placed & { type: 'step'; tracks: TimelineTrack[] })
  | (Placed & { type: 'sequence' | 'parallel'; children: TimelineDescription[] })
  | (Placed & { type: 'stagger'; interval: number; children: TimelineDescription[] });

/** A command for a timeline, applied at the time of the frame that carries it. */
export type TimelineCommand = {
  timeline: number;
  /** Increases with every command; events echo the last one applied. */
  sequence: number;
} & (
  | { type: 'create'; description: TimelineDescription }
  | { type: 'play' | 'pause' | 'reverse' | 'cancel' }
  | { type: 'seek'; time: number }
  | { type: 'seek'; label: string }
  | { type: 'speed'; speed: number }
);

/** A timeline reached its end (or its start, reversed), or was cancelled. */
export interface TimelineEvent {
  phase: 'finished' | 'cancelled';
  timeline: number;
  sequence: number;
  time: number;
}

export interface ResolvedTrack {
  track: TimelineTrack;
  /** Milliseconds of timeline time. */
  start: number;
  /** Until it rests; Infinity for one that never does. */
  duration: number;
}

export interface ResolvedTimeline {
  /** In declaration order. */
  tracks: ResolvedTrack[];
  labels: Map<string, { start: number; end: number }>;
  /** The latest end, never negative. */
  duration: number;
}

/** The spec with keyframe values as component vectors. */
function vectorSpec(spec: AnimationSpec): VectorSpec {
  return spec.type === 'keyframes'
    ? { ...spec, frames: spec.frames.map((frame) => ({ ...frame, value: toVector(frame.value) })) }
    : spec;
}

const trackDuration = (track: TimelineTrack, defaults: MotionDefaults) =>
  activeDuration(vectorSpec(track.spec), toVector(track.from), toVector(track.to), undefined, {
    thresholds: settleThresholds(kindOf(track.from)),
    defaults,
  });

/**
 * Places every step of a timeline on its clock. Throws for a position that names a label no
 * earlier node defined.
 */
export function resolveTimeline(
  description: TimelineDescription,
  defaults: MotionDefaults = defaultMotion,
): ResolvedTimeline {
  const resolved: ResolvedTimeline = { tracks: [], labels: new Map(), duration: 0 };
  type Extent = { start: number; end: number };
  const position = (
    at: TimelinePosition | undefined,
    fallback: number,
    previous: Extent | undefined,
    group: number,
  ) => {
    let base = fallback;
    if (at?.label !== undefined) {
      const label = resolved.labels.get(at.label);
      if (!label) throw new Error(`Unknown timeline label ${at.label}`);
      base = at.edge === 'end' ? label.end : label.start;
    } else if (at?.edge !== undefined) {
      const anchor = previous ?? { start: group, end: group };
      base = at.edge === 'end' ? anchor.end : anchor.start;
    }
    return base + (at?.offset ?? 0);
  };
  const node = (item: TimelineDescription, fallback: number, previous: Extent | undefined, group: number): Extent => {
    const start = position(item.at, fallback, previous, group);
    if (item.label !== undefined) resolved.labels.set(item.label, { start, end: start });
    let end = start;
    if (item.type === 'step') {
      for (const track of item.tracks) {
        const duration = trackDuration(track, defaults);
        resolved.tracks.push({ track, start, duration });
        end = Math.max(end, start + duration);
      }
    } else {
      let last: Extent | undefined;
      item.children.forEach((child, i) => {
        let at = start;
        if (item.type === 'sequence' && last) at = last.end;
        if (item.type === 'stagger') at = start + i * item.interval;
        last = node(child, at, last, start);
        end = Math.max(end, last.end);
      });
    }
    const label = item.label === undefined ? undefined : resolved.labels.get(item.label);
    if (label) label.end = end;
    return { start, end };
  };
  resolved.duration = Math.max(0, node(description, 0, undefined, 0).end);
  return resolved;
}

/**
 * The value of every property a timeline animates at `time`, in node units: for each layer and
 * property, the track that started last at or before `time` (the later one on a tie), or, before
 * any did, where its first track starts. A track that ended holds its end value.
 */
export function sampleTimeline(
  resolved: ResolvedTimeline,
  time: number,
  defaults: MotionDefaults,
  visit: (layer: number, property: TimelineProperty, value: MotionValue, track: TimelineTrack) => void,
) {
  createTimelineSampler(resolved)(time, defaults, visit);
}

/** Reuse the channel index across frames of a retained, immutable timeline. */
export function createTimelineSampler(resolved: ResolvedTimeline) {
  const keys = new Map<string, ResolvedTrack[]>();
  for (const track of resolved.tracks) {
    const key = `${track.track.layer}:${track.track.property}`;
    const list = keys.get(key);
    if (list) list.push(track);
    else keys.set(key, [track]);
  }
  return (time: number, defaults: MotionDefaults, visit: Parameters<typeof sampleTimeline>[3]) => {
    for (const candidates of keys.values()) {
      let active: ResolvedTrack | undefined;
      let first: ResolvedTrack | undefined;
      for (const track of candidates) {
        if (track.start <= time && (!active || track.start >= active.start)) active = track;
        if (!first || track.start < first.start) first = track;
      }
      if (!active) {
        if (!first) continue;
        const { track } = first;
        visit(track.layer, track.property, track.from, track);
        continue;
      }
      const { track } = active;
      visit(
        track.layer,
        track.property,
        sampleOnClock(track.spec, track.from, track.to, time, active.start, undefined, defaults).value,
        track,
      );
    }
  };
}

/** A value in node units as the layer record carries it. */
export function toLayer(value: MotionValue, track: TimelineTrack): MotionValue {
  const length = track.units?.length ?? 1;
  switch (track.property) {
    case 'opacity':
      return (value as number) * (track.units?.alpha ?? 1);
    case 'cornerRadius':
    case 'translateX':
    case 'translateY':
      return (value as number) * length;
    case 'transform': {
      const t = value as Extract<MotionValue, { translateX: number }>;
      return { ...t, translateX: t.translateX * length, translateY: t.translateY * length };
    }
    case 'background':
    case 'scaleX':
    case 'scaleY':
    case 'rotation':
    case 'anchorX':
    case 'anchorY':
      return value;
  }
}

interface Clock {
  resolved: ResolvedTimeline;
  time: number;
  anchor: number;
  speed: number;
  sequence: number;
  direction: 1 | -1;
  paused: boolean;
  finished: boolean;
}

const clockAt = (clock: Clock, now: number) =>
  clock.paused || clock.finished
    ? clock.time
    : Math.min(
        clock.resolved.duration,
        Math.max(0, clock.time + Math.max(0, now - clock.anchor) * clock.speed * clock.direction),
      );

/**
 * The timelines a compositor runs, with their clocks. A timeline starts paused at time 0. `play`
 * runs it in its direction (from the start again when it is at its end, as Web Animations do),
 * `reverse` turns its direction and plays, `pause` holds it, `seek` moves it to a time or label
 * and keeps it playing or paused, `speed` scales how fast it runs and `cancel` removes it. A
 * timeline that reaches its end, or its start when reversed, finishes and holds its values until
 * it is cancelled, as Web Animations' fill 'both' does.
 */
export class Timelines {
  readonly #timelines = new Map<number, Clock>();
  #lastRefresh = 0;
  #presented = new Map<string, MotionValue>();
  #events: TimelineEvent[] = [];

  /** Applies commands at `time`; a malformed one is ignored. True when a value may have changed. */
  apply(commands: readonly TimelineCommand[], time: number, defaults: MotionDefaults = defaultMotion): boolean {
    let changed = false;
    for (const command of commands) {
      if (command.type === 'create') {
        let resolved: ResolvedTimeline;
        try {
          resolved = resolveTimeline(command.description, defaults);
        } catch {
          continue;
        }
        this.#timelines.set(command.timeline, {
          resolved,
          time: 0,
          anchor: time,
          speed: 1,
          sequence: command.sequence,
          direction: 1,
          paused: true,
          finished: false,
        });
        changed = true;
        continue;
      }
      const clock = this.#timelines.get(command.timeline);
      if (!clock) continue;
      if (command.type === 'cancel') {
        this.#events.push({
          phase: 'cancelled',
          timeline: command.timeline,
          sequence: command.sequence,
          time: clockAt(clock, time),
        });
        this.#timelines.delete(command.timeline);
        changed = true;
        continue;
      }
      const duration = clock.resolved.duration;
      let now = clockAt(clock, time);
      switch (command.type) {
        case 'play':
          if (clock.direction > 0 && now >= duration) now = 0;
          if (clock.direction < 0 && now <= 0) now = duration;
          clock.paused = clock.finished = false;
          break;
        case 'pause':
          // A pause can be the first observation of the terminal instant,
          // especially on a dormant fallback clock. Settle the running
          // sequence before replacing it and disabling further samples.
          if (!clock.paused && !clock.finished) this.#finishIfDue(command.timeline, clock, now, time);
          clock.paused = true;
          break;
        case 'seek':
          if ('label' in command) {
            const label = clock.resolved.labels.get(command.label);
            if (!label) continue;
            now = label.start;
          } else now = command.time;
          now = Math.min(duration, Math.max(0, now));
          clock.finished = false;
          break;
        case 'reverse':
          clock.direction = clock.direction > 0 ? -1 : 1;
          clock.paused = clock.finished = false;
          break;
        case 'speed':
          if (command.speed > 0 && Number.isFinite(command.speed)) clock.speed = command.speed;
          break;
      }
      clock.time = now;
      clock.anchor = time;
      clock.sequence = command.sequence;
      changed = true;
    }
    if (changed) this.#refresh(defaults, time);
    return changed;
  }

  /** Advances the clocks to `time` and samples them; true when a presented value changed. */
  sample(time: number, defaults: MotionDefaults = defaultMotion): boolean {
    let changed = false;
    for (const [id, clock] of this.#timelines) {
      if (clock.paused || clock.finished) continue;
      changed = true;
      this.#finishIfDue(id, clock, clockAt(clock, time), time);
    }
    if (changed) this.#refresh(defaults, time);
    return changed;
  }

  #finishIfDue(id: number, clock: Clock, now: number, time: number) {
    if ((clock.direction > 0 && now >= clock.resolved.duration) || (clock.direction < 0 && now <= 0)) {
      clock.time = now;
      clock.anchor = time;
      clock.finished = true;
      this.#events.push({ phase: 'finished', timeline: id, sequence: clock.sequence, time: now });
    }
  }

  #refresh(defaults: MotionDefaults, now: number) {
    this.#lastRefresh = now;
    this.#presented = new Map();
    // A later timeline's value for the same property replaces an earlier one's.
    for (const clock of this.#timelines.values())
      sampleTimeline(clock.resolved, clockAt(clock, now), defaults, (layer, property, value, track) =>
        this.#presented.set(`${layer}:${property}`, toLayer(value, track)),
      );
  }

  /** A timeline plays: it needs a frame at every display refresh. */
  running(): boolean {
    for (const clock of this.#timelines.values()) if (!clock.paused && !clock.finished) return true;
    return false;
  }

  get size() {
    return this.#timelines.size;
  }

  /** The value a timeline presents for a layer's property, in layer record units. */
  presented(layer: number, property: TimelineProperty): MotionValue | undefined {
    return this.#presented.get(`${layer}:${property}`);
  }

  takeEvents(): TimelineEvent[] {
    const events = this.#events;
    this.#events = [];
    return events;
  }

  /** Cancels every timeline. */
  clear() {
    for (const [id, clock] of this.#timelines)
      this.#events.push({
        phase: 'cancelled',
        timeline: id,
        sequence: clock.sequence,
        time: clockAt(clock, this.#lastRefresh),
      });
    this.#timelines.clear();
    this.#presented = new Map();
  }

  /** A timeline's time at `now`; undefined when it does not exist. */
  time(timeline: number, now: number): number | undefined {
    const clock = this.#timelines.get(timeline);
    return clock && clockAt(clock, now);
  }
}
