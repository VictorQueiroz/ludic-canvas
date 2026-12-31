import type { MotionDefaults } from '../motion/spec.ts';
import { AnimatedNode, AnimatedValue, AnimationInterrupted, DerivedValue } from '../runtime/motion/animated-value.ts';
import {
  AnimatedValueSystem,
  type AnimatedValueBinding,
  type AnimatedValueCommand,
  type AnimatedValueEvent,
} from '../runtime/motion/values.ts';
import { checkId } from './layer-cache.ts';
import { copyValueCommand } from './timeline-command.ts';

type Channel = { node: AnimatedNode; factor: number };
type Scroll = { node: AnimatedValue; scrollRegion: number; offset: number };
const channels = new Set(['opacity', 'scaleX', 'scaleY', 'translateX', 'translateY', 'rotation']);

/** Per-surface host clock. Evaluate the same scalar, spring and expression code as the local fallback. */
export class LayerValuePlayer {
  #now = 0;
  readonly #system = new AnimatedValueSystem(() => this.#now);
  readonly #nodes = new Map<number, AnimatedNode>();
  readonly #active = new Map<number, number>();
  #events: AnimatedValueEvent[] = [];
  #channels = new Map<number, Map<string, Channel>>();
  #scroll = new Map<number, Scroll>();
  constructor(defaults?: () => MotionDefaults) {
    if (defaults) this.#system.defaults = defaults;
  }

  #report(handle: number, phase: AnimatedValueEvent['phase']) {
    const id = this.#active.get(handle);
    if (id === undefined) return;
    const node = this.#nodes.get(handle);
    if (!node) return;
    // A later command in the same batch can replace a run before the next
    // clock tick. Sample only that handle, including zero-duration endpoints.
    if (phase === 'interrupted' && node instanceof AnimatedValue && !node.tick(this.#now)) phase = 'completed';
    this.#events.push({ handle, id, phase, value: node.value, velocity: node.velocity });
    if (phase !== 'started') this.#active.delete(handle);
  }

  #advance(now: number) {
    if (!Number.isFinite(now)) throw new Error('Expected a finite host clock');
    this.#now = now;
    this.#system.tick(now);
    for (const handle of this.#active.keys()) {
      const node = this.#nodes.get(handle);
      if (node instanceof AnimatedValue && !node.isRunning) this.#report(handle, 'completed');
    }
  }

  /** Accept commands in order, immediately, even between submissions. Time is in milliseconds. */
  apply(commands: readonly AnimatedValueCommand[], now: number) {
    this.#advance(now);
    for (const input of commands) {
      const command = copyValueCommand(input);
      const { handle } = command;
      if (!Number.isSafeInteger(handle) || handle < 1) throw new Error('Expected a positive value handle');
      const node = this.#nodes.get(handle);
      if (command.op === 'create' || command.op === 'derive') {
        if (node) throw new Error('Duplicate animated value');
        if (command.op === 'create') this.#nodes.set(handle, new AnimatedValue(this.#system, command.value));
        else {
          const source = this.#nodes.get(command.input);
          if (!source) throw new Error('Unknown expression input');
          this.#nodes.set(handle, new DerivedValue(this.#system, source, command.expression));
        }
        continue;
      }
      if (!node) throw new Error('Unknown animated value');
      if (command.op === 'destroy') {
        this.#report(handle, 'interrupted');
        node.destroy();
        this.#nodes.delete(handle);
        continue;
      }
      if (!(node instanceof AnimatedValue)) throw new Error('Cannot write to a derived value');
      if (command.op === 'animate') {
        if (
          !Number.isSafeInteger(command.id) ||
          command.id < 1 ||
          !Number.isFinite(command.target) ||
          !Number.isFinite(command.velocity ?? 0)
        )
          throw new Error('Invalid animation command');
        this.#report(handle, 'interrupted');
        // Interruptions reach the owner as events. Anything else is a defect and must surface.
        node.animateTo(command.target, command.spec, command.velocity).catch((error: unknown) => {
          if (!(error instanceof AnimationInterrupted)) throw error;
        });
        this.#active.set(handle, command.id);
        this.#report(handle, 'started');
      } else if (command.op === 'snap') {
        if (!Number.isFinite(command.value)) throw new Error('Invalid value sample');
        this.#report(handle, 'interrupted');
        node.snapTo(command.value);
      } else if (command.op === 'stop') {
        this.#report(handle, 'interrupted');
        node.stop();
      } else throw new Error('Unknown animated value command');
    }
  }

  /** Validate before decoding. Install links only when the complete frame is accepted. */
  stage(bindings: readonly AnimatedValueBinding[] = []) {
    const next = new Map<number, Map<string, Channel>>(),
      scroll = new Map<number, Scroll>();
    for (const binding of bindings) {
      const node = this.#nodes.get(binding.handle);
      if (!node) throw new Error('Unknown value binding');
      if ('scrollRegion' in binding) {
        checkId(binding.scrollRegion);
        if (!(node instanceof AnimatedValue) || scroll.has(binding.handle) || !Number.isFinite(binding.offset))
          throw new Error('Invalid scroll binding');
        scroll.set(binding.handle, { node, scrollRegion: binding.scrollRegion, offset: binding.offset });
      } else {
        checkId(binding.layer);
        let layer = next.get(binding.layer);
        if (!layer) next.set(binding.layer, (layer = new Map<string, Channel>()));
        if (!channels.has(binding.channel) || layer.has(binding.channel) || !Number.isFinite(binding.factor))
          throw new Error('Invalid layer binding');
        layer.set(binding.channel, { node, factor: binding.factor });
      }
    }
    return () => {
      this.#channels = next;
      this.#scroll = scroll;
    };
  }

  /** Take host scroll samples before evaluating any expressions or layer channels. */
  sample(now: number, offsets?: ReadonlyMap<number, number>) {
    this.#advance(now);
    for (const [handle, binding] of this.#scroll) {
      const node = binding.node;
      if (!node.belongsTo(this.#system)) continue;
      const offset = offsets?.get(binding.scrollRegion) ?? binding.offset;
      if (!Number.isFinite(offset)) throw new Error('Invalid scroll offset');
      this.#report(handle, 'interrupted');
      node.stop();
      node.follow(offset);
    }
  }
  presented(layer: number, channel: string) {
    const binding = this.#channels.get(layer)?.get(channel);
    if (!binding?.node.belongsTo(this.#system)) return;
    const value = binding.node.value * binding.factor;
    if (!Number.isFinite(Math.fround(value))) throw new Error('Non-finite layer binding');
    return channel === 'scaleX' || channel === 'scaleY' ? Math.max(0, value) : value;
  }
  /** Snapshot scalar handles after sampling the frame, for retirement readback. */
  snapshot() {
    const samples = new Map<number, number>();
    for (const [handle, node] of this.#nodes) samples.set(handle, node.value);
    return samples;
  }
  running() {
    return this.#active.size > 0;
  }
  takeEvents() {
    const events = this.#events;
    this.#events = [];
    return events;
  }
  clear() {
    for (const [handle, node] of this.#nodes) {
      this.#report(handle, 'interrupted');
      node.destroy();
    }
    this.#nodes.clear();
    this.#channels.clear();
    this.#scroll.clear();
  }
}
