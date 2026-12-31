import { LayerAnimations } from './layer-animations.ts';
import { contentIndex, applyPatches, applyBlends } from './content-patches.ts';
import type { LayerValuePlayer } from './layer-values.ts';
import { Timelines, resolveTimeline, type TimelineCommand } from '../motion/timeline.ts';
import type { Color, Transform } from '../motion/spec.ts';
import { kindOf, toVector } from '../motion/values.ts';
import { patchCodes, type DrawFrame } from './commands.ts';
import { DRAW_COMMAND_STRIDE as stride, DrawOp, patchCode } from './draw-ops.ts';
import { checkId } from './layer-cache.ts';
import { RetainedLayerDecoder } from './layer-decoder.ts';
import { copyTimelineCommand } from './timeline-command.ts';

const properties = {
  anchorX: 6,
  anchorY: 7,
  opacity: 8,
  translateX: 9,
  translateY: 10,
  scaleX: 11,
  scaleY: 12,
  rotation: 13,
  cornerRadius: 14,
} as const;
const keys = Object.keys(properties) as (keyof typeof properties)[];

// Validate before touching either the clock or layer history. A bad description
// must not silently turn an accepted create into a handle that never finishes.
function validate(command: TimelineCommand) {
  if (!Number.isSafeInteger(command.timeline) || !Number.isSafeInteger(command.sequence))
    throw new Error('Invalid timeline identity');
  if (command.type === 'speed' && (!Number.isFinite(command.speed) || command.speed <= 0))
    throw new Error('Invalid playback speed');
  if (command.type === 'seek' && 'time' in command && !Number.isFinite(command.time))
    throw new Error('Invalid seek position');
  if (command.type !== 'create') return;
  for (const { track } of resolveTimeline(command.description).tracks) {
    checkId(track.layer);
    const kind = track.property === 'background' ? 'color' : track.property === 'transform' ? 'transform' : 'scalar';
    const values = [track.from, track.to];
    if (track.spec.type === 'keyframes') for (const frame of track.spec.frames) values.push(frame.value);
    for (const value of values) {
      const components = toVector(value);
      if (kindOf(value) !== kind || (kind === 'color' && components.length !== 4) || !components.every(Number.isFinite))
        throw new Error('Invalid timeline channel value');
    }
    if (!Number.isFinite(track.units?.length ?? 1) || !Number.isFinite(track.units?.alpha ?? 1))
      throw new Error('Invalid timeline units');
  }
}

/** Host-side retained list and presentation clock for one surface. No React or rasterizer required. */
export class LayerTimelinePlayer {
  readonly #decoder = new RetainedLayerDecoder();
  readonly #clock = new Timelines();
  #model?: DrawFrame;
  readonly #animations = new LayerAnimations();
  #blends: ReturnType<typeof contentIndex>['blends'] = [];
  #patches: ReturnType<typeof contentIndex>['patches'] = [];
  #layers: number[] = [];
  readonly #values: LayerValuePlayer | undefined;
  constructor(values?: LayerValuePlayer) {
    this.#values = values;
  }

  /** Apply once per accepted submission. DrawFrame.time is in seconds. */
  submit(frame: DrawFrame) {
    const now = frame.time * 1000;
    if (frame.version !== 2 || !Number.isFinite(now)) {
      this.#decoder.clear();
      throw new Error('Expected a version 2 frame with a finite timestamp');
    }
    const commands = frame.timelines?.map(copyTimelineCommand);
    let bind;
    try {
      if (frame.bindings?.length && !this.#values) throw new Error('Missing animated value player');
      bind = this.#values?.stage(frame.bindings);
      commands?.forEach(validate);
    } catch (error) {
      this.#decoder.clear();
      throw error;
    }
    const model = this.#decoder.decode(frame);
    try {
      const index = contentIndex(model.commands);
      this.#animations.submit(frame.animations, index.layers, now, index.states);
      this.#blends = index.blends;
      this.#layers = index.offsets;
      this.#patches = index.patches;
    } catch (error) {
      this.#decoder.clear();
      throw error;
    }
    delete model.animations;
    delete model.timelines;
    delete model.bindings;
    bind?.();
    this.#model = model;

    if (commands) this.#clock.apply(commands, now);
    this.#clock.sample(now);
  }

  // Layer headers and tagged primitives must resolve the same override.
  readonly #presented = (layer: number, property: keyof typeof properties, transform?: Transform) => {
    const value =
      this.#clock.presented(layer, property) ??
      (transform && Object.hasOwn(transform, property) ? transform[property as keyof Transform] : undefined) ??
      this.#values?.presented(layer, property) ??
      this.#animations.presented(layer, property);
    if (typeof value !== 'number') return;
    return property === 'cornerRadius' ? Math.max(0, value) : value;
  };

  /** Return an owned, expanded list at the host clock time in milliseconds. */
  sample(now: number, offsets?: ReadonlyMap<number, number>): DrawFrame | undefined {
    this.#values?.sample(now, offsets);
    if (!this.#model) return;
    if (!Number.isFinite(now)) throw new Error('Expected a finite presentation time');
    this.#clock.sample(now);
    const commands = this.#model.commands.slice();
    this.#animations.sample(now);
    applyPatches(commands, this.#patches, this.#animations, this.#presented, now);
    applyBlends(commands, this.#blends, this.#animations);
    if (this.#clock.size || this.#values || this.#animations.size) {
      for (const at of this.#layers) {
        const layer = commands[at + 1] ?? 0;
        const transform = this.#clock.presented(layer, 'transform') as Transform | undefined;
        for (const property of keys) {
          const value = this.#presented(layer, property, transform);
          if (value !== undefined) commands[at + properties[property]] = value;
        }
        commands[at + 2] = (commands[at + 2] ?? 0) + Number(this.#animations.presented(layer, 'moveX') ?? 0);
        commands[at + 3] = (commands[at + 3] ?? 0) + Number(this.#animations.presented(layer, 'moveY') ?? 0);
        const background = this.#clock.presented(layer, 'background') as Color | undefined;
        if (background) {
          // The layer's own solid background precedes child content, after any glow or clip.
          let rect = at + stride;
          while (commands[rect] === DrawOp.Glow || commands[rect] === DrawOp.Clip) rect += stride;
          // Only cross the dedicated glow layer, never a child view's own content.
          if (
            commands[rect] === DrawOp.LayerOpen &&
            commands[rect + stride] === DrawOp.Glow &&
            patchCode(commands, rect + stride) === patchCodes.glowPulse &&
            commands[rect + 2 * stride] === DrawOp.LayerClose
          )
            rect += 3 * stride;
          if (
            commands[rect] === DrawOp.Rect &&
            commands[rect + 1] === 0 &&
            commands[rect + 2] === 0 &&
            commands[rect + 3] === commands[at + 4] &&
            commands[rect + 4] === commands[at + 5]
          )
            commands.set(background, rect + 5);
        }
      }
    }
    return { ...this.#model, time: now / 1000, commands, resources: [...this.#model.resources] };
  }
  running() {
    return this.#animations.running() || this.#clock.running() || !!this.#values?.running();
  }
  takeAnimationEvents() {
    return this.#animations.takeEvents();
  }
  takeEvents() {
    return this.#clock.takeEvents();
  }
  /** Release the retained list and enqueue cancellation events for live handles. */
  clear() {
    this.#animations.clear();
    this.#blends = [];
    this.#patches = [];
    this.#values?.clear();
    this.#clock.clear();
    this.#decoder.clear();
    this.#model = undefined;
    this.#layers = [];
  }
}
