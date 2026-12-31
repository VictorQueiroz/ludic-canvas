import { evaluateExpression } from '../../motion/expression.ts';
import { withDefaults } from './transition-spec.ts';
import { sampleTween, settledTween, type Tween } from './channel.ts';
import type { HostNode } from '../nodes.ts';
import type { LayerSpace } from '../presence/origin.ts';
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

type Link = Extract<AnimatedValueBinding, { layer: number }>;
type Sample = {
  link: Link;
  independent?: boolean;
  factorClock?: { uniform: Tween; factor: Tween };
  key: 'opacity' | 'translateX' | 'translateY' | 'scale' | 'scaleX' | 'scaleY' | 'rotate';
};

type LayerSamples = { links: Sample[]; x: number; y: number };

function restorePose(
  pose: NonNullable<HostNode['shown']>,
  accepted: LayerSamples,
  samples: ReadonlyMap<number, number>,
) {
  // A bound axis can override (rather than multiply) a bound uniform
  // scale. Reconstruct the two accepted products before freezing them.
  // A suppressed binding may have been locally normalized before submission.
  // Keep its accepted layer units, not a recomposed model approximation.
  let { x, y } = accepted;
  for (const { link, key } of accepted.links) {
    const value = samples.get(link.handle);
    if (value === undefined) continue;
    if (key === 'scale') pose.scale = value;
    if (link.channel === 'scaleX') {
      x = Math.max(0, value * link.factor);
    } else if (link.channel === 'scaleY') {
      y = Math.max(0, value * link.factor);
    } else pose[key] = value;
  }
  if (pose.scale * pose.scaleX !== x || pose.scale * pose.scaleY !== y) {
    if (pose.scale <= 0) pose.scale = 1;
    pose.scaleX = x / pose.scale;
    pose.scaleY = y / pose.scale;
  }
}

/** One committed component graph. React may abandon renders, so allocating a
 * hook or inline expression must not, by itself, create a host resource. */
export class HostedValues extends AnimatedValueSystem {
  #next = 0;
  #accepted = new Map<number, LayerSamples>();
  #staged = new Map<number, LayerSamples>();

  // Use the accepted links, not a pending React style or the hook mirror.
  // A departing ancestor's layer is also the coordinate basis for child exits.
  capture(node: HostNode, samples: ReadonlyMap<number, number>) {
    const pose = node.shown;
    const accepted = this.#accepted.get(node.id);
    if (pose && accepted) restorePose(pose, accepted, samples);
    for (let space: LayerSpace | undefined = node.shownOrigin?.space; space; space = space.parent) {
      for (const { link } of this.#accepted.get(space.id)?.links ?? []) {
        const value = samples.get(link.handle);
        if (value !== undefined) {
          const product = value * link.factor;
          space.props = {
            ...space.props,
            [link.channel]: link.channel === 'scaleX' || link.channel === 'scaleY' ? Math.max(0, product) : product,
          };
        }
      }
    }
  }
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
    super.command(
      command.op === 'animate' ? { ...command, spec: withDefaults(command.spec, this.defaults()) } : command,
    );
  }
  // A removed hook stops receiving reports immediately, but its accepted
  // layer can still be replayed until the renderer takes a replacement.
  readonly #retired = new Set<AnimatedNode>();
  override unregister(node: AnimatedNode) {
    if (this.#live.has(node.handle)) this.#retired.add(node);
  }
  #release(node: AnimatedNode) {
    if (!this.#live.has(node.handle)) return;
    // The host can release a source only after its dependent expressions.
    for (const child of this.#outputs.get(node) ?? []) this.#release(child);
    if (node instanceof DerivedValue) {
      const siblings = this.#outputs.get(node.input);
      siblings?.delete(node);
      if (!siblings?.size) this.#outputs.delete(node.input);
    }
    super.command({ op: 'destroy', handle: node.handle });
    this.#live.delete(node.handle);
  }
  override event(event: AnimatedValueEvent) {
    const node = this.#live.get(event.handle);
    if (node && !this.#retired.has(node)) node.receive(event);
  }

  mount(value: AnimatedValue) {
    super.command({ op: 'create', handle: value.handle, value: value.value });
    this.#live.set(value.handle, value);
  }

  finishAnimations() {
    for (const node of this.#live.values()) if (node instanceof AnimatedValue) node.finishHosted();
  }

  #samples?: ReadonlyMap<number, number>;
  // Ordinary retained frames never need a round trip. Share one readback
  // across local takeovers during the same submission.
  sample(node: HostNode, source: AnimatedNode): number | undefined {
    this.#samples ??= node.ctx.presentedValues?.();
    const current = this.#samples?.get(source.handle);
    if (current !== undefined || !(source instanceof DerivedValue)) return current;
    // Inline derivations may not be registered until this frame is bound.
    const input = this.sample(node, source.input);
    return input === undefined ? undefined : evaluateExpression(source.steps, input).value;
  }
  // Division cannot express an independent axis against a collapsed
  // uniform scale. Tween that axis in layer units until it reaches zero.
  readonly uniformOrigins = new WeakSet<Tween>();
  readonly absoluteAxes = new WeakSet<Tween>();
  handoff(node: HostNode, style: ViewStyle, now: number) {
    const accepted = this.#accepted.get(node.id);
    if (!accepted || !node.shown || !accepted.links.some(({ key }) => !(style[key] instanceof AnimatedNode))) return;
    this.#samples ??= node.ctx.presentedValues?.();
    if (!this.#samples) return;
    const pose = { ...node.shown };
    restorePose(pose, accepted, this.#samples);
    for (const { key, link } of accepted.links) {
      if (style[key] instanceof AnimatedNode) continue;
      // A collapsed uniform is normalized to one for pose decomposition.
      // Its two zero multipliers are not separate bindings to hand off.
      const collapsed = key === 'scale' && (this.#samples.get(link.handle) ?? 1) <= 0;
      if (
        collapsed &&
        accepted.links.some(
          ({ key }) => (key === 'scaleX' || key === 'scaleY') && !(style[key] instanceof AnimatedNode),
        )
      ) {
        // Zero cannot represent an independent nonzero axis. Keep the
        // normalized basis and seed both products, including the unbound
        // sibling which must still grow from zero.
        node.tweens.set('scale', settledTween([1], now));
        for (const axis of ['scaleX', 'scaleY'] as const) {
          const seed = settledTween([pose[axis]], now);
          if (!accepted.links.some((sample) => sample.key === axis)) this.uniformOrigins.add(seed);
          node.tweens.set(axis, seed);
        }
        continue;
      }
      const origin = settledTween([collapsed ? 0 : pose[key]], now);
      if (
        (key === 'scaleX' || key === 'scaleY') &&
        style.scale instanceof AnimatedNode &&
        (this.sample(node, style.scale) ?? style.scale.value) <= 0
      )
        this.absoluteAxes.add(origin);
      node.tweens.set(key, origin);
    }
  }
  begin() {
    this.#samples = undefined;
    this.#staged.clear();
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
    this.#samples = undefined;
    // Derivations are sent before the layer batch. A rejected batch must
    // leave the previous graph alive without retaining speculative nodes.
    const created = this.#created.splice(0);
    if (!accepted) {
      for (const node of created) this.#release(node);
      return;
    }
    [this.#accepted, this.#staged] = [this.#staged, this.#accepted];
    for (const node of this.#retired) this.#release(node);
    this.#retired.clear();
    for (const value of this.#live.values())
      if (value instanceof DerivedValue && !this.#used.has(value.handle)) this.#release(value);
  }
  clear() {
    for (const node of this.#live.values()) this.#release(node);
    this.#retired.clear();
    this.#accepted.clear();
    this.#staged.clear();
  }

  bind(
    batch: RenderContext,
    node: HostNode,
    now: number,
    defaults: Parameters<typeof sampleTween>[2],
    style: ViewStyle,
    length: number,
    alpha: number,
    scale: number,
    axes: Pick<NonNullable<HostNode['shown']>, 'scaleX' | 'scaleY'>,
    x: number,
    y: number,
    timeline: ReturnType<TimelineRegistry['values']>,
    baseScale: number,
    controlled?: ReadonlySet<string>,
  ) {
    const layer = node.id;
    const links: Sample[] = [];
    this.#staged.set(layer, { links, x, y });
    const channel = (
      source: number | AnimatedNode | undefined,
      key: Extract<AnimatedValueBinding, { layer: number }>['channel'],
      factor: number,
      property: Sample['key'] = key === 'rotation' ? 'rotate' : key,
      factorClock?: Sample['factorClock'],
    ) => {
      if (!(source instanceof AnimatedNode)) return;
      this.#require(source);
      if (controlled?.has(property)) return;
      const link = { layer, channel: key, handle: source.handle, factor };
      links.push({ link, key: property, factorClock, independent: style.scale instanceof AnimatedNode });
      batch.bind!(link);
    };
    // A timeline may still run locally (unsupported track or capability).
    // Do not let a live host binding overwrite that channel's sampled header.
    if (timeline?.opacity === undefined) channel(style.opacity, 'opacity', alpha);
    if (timeline?.translateX === undefined) channel(style.translateX, 'translateX', length);
    if (timeline?.translateY === undefined) channel(style.translateY, 'translateY', length);
    channel(style.rotate, 'rotation', 1);
    for (const key of ['scaleX', 'scaleY'] as const) {
      const axis = style[key];
      if (axis instanceof AnimatedNode) {
        let factor = timeline?.scale ?? scale;
        if (timeline?.scale === undefined && style.scale instanceof AnimatedNode) {
          // The independent binding already supplies its full axis target.
          // Apply only the fraction contributed by local presence.
          factor = 1;
          if (controlled?.has('scale')) {
            const target = this.sample(node, style.scale) ?? style.scale.value;
            if (target > 0) factor = scale / target;
          }
        }
        const uniform = node.tweens.get('scale');
        let clock: Sample['factorClock'];
        if (uniform && timeline?.scale === undefined && !(style.scale instanceof AnimatedNode)) {
          // When a uniform binding becomes numeric, an independently bound
          // axis starts at its own accepted multiplier, not the old uniform
          // value. Follow the same clock without restarting it each paint.
          const prior = this.#accepted.get(layer)?.links.find((sample) => sample.key === key);
          // Keep an independent clock: sampling the uniform clears its spec
          // at settlement, including when autoreverse ends at the origin.
          if (prior?.factorClock?.uniform === uniform) clock = { uniform, factor: { ...prior.factorClock.factor } };
          else if (uniform.spec && (prior?.independent || prior?.factorClock)) {
            // Retarget the unmodulated clock, not the previous link (which
            // includes transient presence). Do not mutate accepted state.
            const from = prior.factorClock ? sampleTween({ ...prior.factorClock.factor }, now, defaults).value[0]! : 1;
            clock = { uniform, factor: { ...uniform, from: [from] } };
          }
          if (clock) {
            // Presence is already in the header. Apply its fraction once,
            // not as part of the independent clock's starting value.
            const fraction = controlled?.has('scale') && baseScale > 0 ? scale / baseScale : 1;
            factor = sampleTween(clock.factor, now, defaults).value[0]! * fraction;
          }
        }
        channel(axis, key, Math.max(0, factor), key, clock);
      } else if (timeline?.scale === undefined && !this.absoluteAxes.has(node.tweens.get(key)!))
        channel(style.scale, key, Math.max(0, axes[key]), 'scale');
    }
  }
}
