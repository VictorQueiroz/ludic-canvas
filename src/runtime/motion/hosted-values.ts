import type { TimelineRegistry } from '../timelines.ts';
import type { RenderContext } from '../../platform/contracts.ts';
import { AnimatedNode, AnimatedValue, DerivedValue } from './animated-value.ts';
import {
  AnimatedValueSystem,
  type AnimatedValueBinding,
  type AnimatedValueCommand,
  type AnimatedValueEvent,
} from './values.ts';
import type { ViewStyle } from '../types.ts';

/** One committed component graph. React may abandon renders, so allocating a
 * hook or inline expression must not, by itself, create a host resource. */
export class HostedValues extends AnimatedValueSystem {
  #next = 0;
  readonly #live = new Map<number, AnimatedNode>();
  readonly #created: DerivedValue[] = [];
  readonly #used = new Set<number>();
  readonly #outputs = new Map<AnimatedNode, Set<DerivedValue>>();

  override register() {
    return ++this.#next;
  }
  override command(command: AnimatedValueCommand) {
    if (command.op === 'create' || command.op === 'derive') return;
    if (!this.#live.has(command.handle)) throw new Error('Cannot animate before mounting');
    super.command(command);
  }
  override unregister(node: AnimatedNode) {
    if (!this.#live.has(node.handle)) return;
    // The host can release a source only after its dependent expressions.
    for (const child of this.#outputs.get(node) ?? []) this.unregister(child);
    if (node instanceof DerivedValue) {
      const siblings = this.#outputs.get(node.input);
      siblings?.delete(node);
      if (!siblings?.size) this.#outputs.delete(node.input);
    }
    super.command({ op: 'destroy', handle: node.handle });
    this.#live.delete(node.handle);
  }
  override event(event: AnimatedValueEvent) {
    this.#live.get(event.handle)?.receive(event);
  }

  mount(value: AnimatedValue) {
    super.command({ op: 'create', handle: value.handle, value: value.value });
    this.#live.set(value.handle, value);
  }

  finishAnimations() {
    for (const node of this.#live.values()) if (node instanceof AnimatedValue) node.finishHosted();
  }

  begin() {
    this.#used.clear();
  }
  #require(node: AnimatedNode) {
    if (!node.belongsTo(this)) throw new Error('Expected a live animated value from this root');
    if (node instanceof DerivedValue) {
      if (this.#used.has(node.handle)) return;
      this.#require(node.input);
      if (!this.#live.has(node.handle)) {
        super.command({ op: 'derive', handle: node.handle, input: node.input.handle, expression: node.steps });
        this.#live.set(node.handle, node);
        this.#created.push(node);
        let outputs = this.#outputs.get(node.input);
        if (!outputs) this.#outputs.set(node.input, (outputs = new Set()));
        outputs.add(node);
      }
      this.#used.add(node.handle);
    } else if (!this.#live.has(node.handle)) throw new Error('Expected a mounted animated value');
  }
  finish(accepted: boolean) {
    // Derivations are sent before the layer batch. A rejected batch must
    // leave the previous graph alive without retaining speculative nodes.
    const created = this.#created.splice(0);
    if (!accepted) {
      for (const node of created) this.unregister(node);
      return;
    }
    for (const value of this.#live.values())
      if (value instanceof DerivedValue && !this.#used.has(value.handle)) this.unregister(value);
  }
  clear() {
    for (const node of this.#live.values()) this.unregister(node);
  }

  bind(
    batch: RenderContext,
    layer: number,
    style: ViewStyle,
    length: number,
    alpha: number,
    scale: number,
    timeline: ReturnType<TimelineRegistry['values']>,
  ) {
    const channel = (
      source: number | AnimatedNode | undefined,
      key: Extract<AnimatedValueBinding, { layer: number }>['channel'],
      factor: number,
    ) => {
      if (!(source instanceof AnimatedNode)) return;
      this.#require(source);
      batch.bind!({ layer, channel: key, handle: source.handle, factor });
    };
    // A timeline may still run locally (unsupported track or capability).
    // Do not let a live host binding overwrite that channel's sampled header.
    if (timeline?.opacity === undefined) channel(style.opacity, 'opacity', alpha);
    if (timeline?.translateX === undefined) channel(style.translateX, 'translateX', length);
    if (timeline?.translateY === undefined) channel(style.translateY, 'translateY', length);
    channel(style.rotate, 'rotation', 1);
    for (const key of ['scaleX', 'scaleY'] as const) {
      const axis = style[key];
      if (axis instanceof AnimatedNode)
        channel(axis, key, timeline?.scale ?? (style.scale instanceof AnimatedNode ? 1 : scale));
      else if (timeline?.scale === undefined) channel(style.scale, key, axis ?? 1);
    }
  }
}
