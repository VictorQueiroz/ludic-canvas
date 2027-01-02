import type { LayerAnimation, LayerAnimationEvent, LayerProperty, RenderContext } from '../../platform/contracts.ts';
import type { AnimationSpec, MotionValue } from '../../motion/spec.ts';
import type { HostNode } from '../nodes.ts';
import type { PaintFrame } from '../paint.ts';
import { transformChannels } from '../presence/motion.ts';
import { nonnegativeScale } from './scale.ts';
import { retarget, settledTween, type Tween } from './channel.ts';
import {
  animationScale,
  motionDefaults,
  resolveSpec,
  transitionFor,
  type AnimatableProperty,
  type Transition,
} from './transition-spec.ts';

type Playback = { key: AnimatableProperty; tween: Tween };
type Held = { node: HostNode; channels: Map<LayerProperty, LayerAnimation & Playback> };

const properties = (key: AnimatableProperty): LayerProperty[] => {
  switch (key) {
    case 'scale':
      return ['scaleX', 'scaleY'];
    case 'rotate':
      return ['rotation'];
    case 'borderRadius':
      return ['cornerRadius'];
    case 'progress':
      return [];
    default:
      return [key];
  }
};
/** What a layer's header holds. Everything else is drawn inside the layer. */
const placement = new Set<string>(transformChannels);
const places = (style: object | undefined) => !!style && transformChannels.some((key) => key in style);
const value = (v: number[], unit: number): MotionValue =>
  v.length === 4 ? [v[0] ?? NaN, v[1] ?? NaN, v[2] ?? NaN, v[3] ?? NaN] : (v[0] ?? NaN) * unit;

// A retiring parent freezes its children at the last locally painted pose.
function insideExit(node: HostNode) {
  for (let parent = node.parent; parent; parent = parent.parent) if (parent.props.exit) return true;
  return false;
}

// These specs can finish away from their model. Keep the existing local
// presentation until a subsequent model change replaces it.
function customEndpoint(transition?: Transition): boolean {
  if (!transition || typeof transition !== 'object') return false;
  if ('type' in transition || 'duration' in transition)
    return (
      ('type' in transition && (transition.type === 'decay' || transition.type === 'keyframes')) ||
      !!transition.autoreverse
    );
  return Object.values(transition).some(customEndpoint);
}

/** Only the model advances on a commit. The host owns the intermediate samples.
 * Never consume a pending spec, or hold a layer, before the submission succeeds. */
export class HostedTransitions {
  #held = new Map<number, Held>();
  // A settled host channel still presents its endpoint. Release it on the next
  // accepted model unless that same transaction replaces it with a new target.
  readonly #settled = new Map<string, LayerAnimation>();
  #next = 0;
  #changes: LayerAnimation[] = [];
  #commit: (() => void)[] = [];
  #rollback: (() => void)[] = [];
  #moving = new Set<number>();
  #frame!: PaintFrame;
  #dpr = 0;
  #deferred?: LayerAnimationEvent[];

  begin(frame: PaintFrame) {
    this.#frame = frame;
    this.#changes = [];
    this.#commit = [];
    this.#rollback = [];
    this.#moving.clear();
  }
  #safeScale(node: HostNode, held?: Held) {
    const { style, transition } = node.props;
    let uniform = false,
      axes = false;
    for (const key of ['scale', 'scaleX', 'scaleY'] as const) {
      const from = node.tweens.get(key)?.to[0] ?? 1;
      const to = style?.[key] ?? 1;
      const active = held?.channels.get(key === 'scale' ? 'scaleX' : key)?.key === key;
      if (from === 1 && to === 1 && !active) continue;
      if (key === 'scale') uniform = true;
      else axes = true;
      // The host cannot compose the uniform factor and an axis in one track.
      if (uniform && axes) return false;
      if (from === to || typeof to !== 'number') continue;
      if (from < 0 || to < 0) return false;
      const policy = transitionFor(transition, key) ?? node.transactions?.get(key);
      const spec = resolveSpec(policy, {
        defaults: motionDefaults(this.#frame.motion),
        scale: 1,
        reducedMotion: false,
      });
      if (spec && !nonnegativeScale(from, to, spec)) return false;
    }
    return true;
  }
  // Spring rest thresholds are absolute. Scaling lengths to device pixels
  // changes the repeat period, so a handoff would resume at a different phase.
  #repeatsInDeviceUnits(node: HostNode) {
    if (this.#frame.dpr === 1) return false;
    return (['translateX', 'translateY', 'borderRadius'] as const).some((key) => {
      const policy = transitionFor(node.props.transition, key) ?? node.transactions?.get(key);
      return typeof policy === 'object' && 'type' in policy && policy.type === 'spring' && !!policy.repeat;
    });
  }
  // Most hosts leave editors to the platform, which follows paintedOpacity, not the layer's sampled alpha.
  // Reuse unchanged branches when a transition retargets or a child is inserted.
  readonly #editors = new WeakMap<HostNode, { revision: number; present: boolean }>();
  #hasEditor(node: HostNode): boolean {
    // The canvas draws these fields, so they move with everything else.
    if (node.ctx.fields) return false;
    if (node.props.editor) return true;
    if (!node.children.length) return false;
    const cached = this.#editors.get(node);
    if (cached?.revision === node.revision) return cached.present;
    const present = node.children.some((child) => 'props' in child && this.#hasEditor(child));
    this.#editors.set(node, { revision: node.revision, present });
    return present;
  }
  // The browser scrolls these on elements of its own, which stay with the page.
  #holdsNativeScroll(node: HostNode) {
    for (const region of this.#frame.nativeScrolling ?? [])
      for (let at: HostNode | undefined = region; at; at = at.parent) if (at === node) return true;
    return false;
  }
  /** `drawn` is false for a node that this picture leaves out. */
  prepare(node: HostNode, parentOpacity: number, parentScale: number, drawn = true) {
    const { style, transition, enter, disabled, hoverStyle, pressStyle } = node.props;
    const held = this.#held.get(node.id);
    if (!held && !transition && !node.transactions?.size) return false;
    // The painter keeps sampling the content of a layer that the host only moves.
    const content = !!this.#frame.batch.patch;
    // A channel already sampled locally must finish there. Its current
    // presentation may be different from the last committed target.
    const local = () => {
      for (const [key, tween] of node.tweens)
        if (!content && !placement.has(key)) continue;
        else if (tween.spec || tween.from.some((value, i) => value !== tween.to[i])) return true;
      return false;
    };
    const eligible =
      drawn &&
      node.type === 'view' &&
      !node.phase &&
      !node.retained &&
      !node.props.exit &&
      !insideExit(node) &&
      !node.props.move &&
      !enter &&
      (content
        ? !node.props.progressRing &&
          !node.props.progressBar &&
          !style?.glow &&
          !style?.backdropBlur &&
          !Array.isArray(style?.background) &&
          !(style && 'innerGlow' in style) &&
          !hoverStyle &&
          !pressStyle &&
          !style?.corners &&
          !style?.edges
        : !places(hoverStyle) && !places(pressStyle)) &&
      !node.ctx.timelines?.holds(node) &&
      node.id <= 0xffffff &&
      parentOpacity === 1 &&
      parentScale === 1 &&
      !node.ctx.timelines?.values(node) &&
      !disabled &&
      !local() &&
      !customEndpoint(transition) &&
      !(node.transactions?.size && [...node.transactions.values()].some(customEndpoint)) &&
      !style?.breathe &&
      !(style?.scale !== undefined && (style.scaleX !== undefined || style.scaleY !== undefined)) &&
      !this.#repeatsInDeviceUnits(node) &&
      this.#safeScale(node, held) &&
      (!held || this.#dpr === this.#frame.dpr) &&
      !this.#holdsNativeScroll(node) &&
      (!this.#hasEditor(node) || !!this.#frame.batch.carriesEditors?.(node.id));
    if (!eligible && held) {
      // The local painter consumes pending policies and replaces tweens in
      // place. Only a successful handoff may publish that new state.
      const { tweens, transactions } = node;
      node.tweens = tweens.copy();
      if (transactions) node.transactions = new Map(transactions);
      this.#rollback.push(() => {
        node.tweens = tweens;
        node.transactions = transactions;
      });
      // Restore the accepted clock only on handoff. A retarget in this same
      // paint must sample the presentation, not the settled model header.
      for (const { property, target, key, tween } of held.channels.values()) {
        node.tweens.set(key, { ...tween });
        if (drawn) this.#changes.push({ layer: node.id, property, target });
      }
      this.#commit.push(() => this.#held.delete(node.id));
    }
    return eligible;
  }
  moving(node: HostNode) {
    return this.#held.has(node.id) || this.#moving.has(node.id);
  }
  /** Only a change that plays has a clock to hold, and an id to report. */
  #stage(node: HostNode, change: LayerAnimation, playback?: Playback) {
    this.#changes.push(change);
    if (playback) this.#moving.add(node.id);
    this.#commit.push(() => {
      let held = this.#held.get(node.id);
      if (playback) {
        if (!held) this.#held.set(node.id, (held = { node, channels: new Map() }));
        held.channels.set(change.property, { ...change, ...playback });
      } else if (held) {
        held.channels.delete(change.property);
        if (!held.channels.size) this.#held.delete(node.id);
      }
    });
  }
  bound(node: HostNode, key: AnimatableProperty) {
    for (const property of properties(key))
      if (this.#held.get(node.id)?.channels.has(property)) this.#stage(node, { layer: node.id, property, target: 0 });
  }
  /** False leaves a change to the painter, when the host only moves layers and this is inside one. */
  channel(node: HostNode, key: AnimatableProperty, target: number[], transition: Transition) {
    if (!this.#frame.batch.patch && !placement.has(key)) return false;
    const before = node.tweens.get(key)?.to;
    const pending = node.transactions?.get(key);
    if (pending !== undefined) this.#commit.push(() => node.transactions?.delete(key));
    const { motion, reducedMotion, dpr, now } = this.#frame;
    const scale = motion ? animationScale(motion) : 1;
    const held = this.#held.get(node.id);
    const same = before?.every((v, i) => v === target[i]);
    if (same) {
      if (!held || (scale && !reducedMotion)) return true;
      // An unchanged target belongs to the running policy, even when it
      // came from a one-shot transaction no longer present on the node.
      for (const property of properties(key)) {
        const previous = held.channels.get(property);
        if (previous?.key === key && !(scale && previous.spec?.reducedMotion === 'keep'))
          this.#stage(node, { layer: node.id, property, target: previous.target });
      }
      return true;
    }
    const policy =
      pending === undefined ? transitionFor(transition, key) : (transitionFor(node.props.transition, key) ?? pending);
    const defaults = motionDefaults(motion);
    this.#commit.push(() => node.tweens.set(key, settledTween(target, now)));
    if (!before) return true;
    let spec: AnimationSpec | undefined;
    if (scale && (!reducedMotion || (typeof policy === 'object' && policy.reducedMotion === 'keep')))
      spec = resolveSpec(policy, { defaults, scale, reducedMotion });
    const unit = key === 'translateX' || key === 'translateY' || key === 'borderRadius' ? dpr : 1;
    if (spec?.type === 'timing')
      spec = {
        ...spec,
        duration: spec.duration === 'platform' ? defaults.duration : spec.duration,
        ...(spec.curve === 'platform' ? { curve: { cubicBezier: defaults.curve } } : {}),
      };
    if (spec?.type === 'spring' && !('mass' in spec))
      spec = {
        ...spec,
        response: spec.response ?? defaults.spring.response,
        dampingFraction: spec.dampingFraction ?? defaults.spring.dampingFraction,
      };
    for (const property of properties(key)) {
      const previous = held?.channels.get(property);
      const origin = previous?.key === key ? { ...previous.tween } : settledTween(before, now);
      this.#stage(
        node,
        {
          layer: node.id,
          property,
          target: value(target, unit),
          ...(spec ? { from: value(before, unit), spec, id: ++this.#next } : {}),
        },
        spec ? { key, tween: retarget(origin, target, spec, now, defaults) } : undefined,
      );
    }
    return true;
  }

  submit(batch: RenderContext) {
    if (this.#settled.size) {
      const stops = new Map(this.#settled);
      for (const { layer, property } of this.#changes) stops.delete(layer + ':' + property);
      for (const stop of stops.values()) batch.animate?.(stop);
    }
    for (const change of this.#changes) batch.animate?.(change);
    // A synchronous bridge can report an instant animation from inside submit.
    this.#deferred = [];
  }
  accepted() {
    this.#settled.clear();
    for (const commit of this.#commit) commit();
    this.#dpr = this.#frame.dpr;
    this.#commit = [];
    this.#rollback = [];
    this.#changes = [];
    for (const [layer, held] of this.#held) if (held.node.destroyed) this.#held.delete(layer);
    this.#flush();
  }
  rejected() {
    for (const restore of this.#rollback) restore();
    this.#changes = [];
    this.#commit = [];
    this.#rollback = [];
    this.#flush();
  }
  #flush() {
    const events = this.#deferred;
    this.#deferred = undefined;
    if (events) for (const event of events) this.event(event);
  }
  event(event: LayerAnimationEvent) {
    if (this.#deferred) {
      this.#deferred.push(event);
      return;
    }
    const held = this.#held.get(event.layer);
    const channel = held?.channels.get(event.property);
    if (!held || channel?.id !== event.id || (event.phase !== 'completed' && event.phase !== 'interrupted')) return;
    const { layer, property } = event;
    const { target, key, tween } = channel;
    if (event.phase === 'completed') this.#settled.set(layer + ':' + property, { layer, property, target });
    // A hidden layer can disappear without a replacement transaction.
    // Its logical clock still advances while the view is mounted.
    else if (!held.node.destroyed) held.node.tweens.set(key, { ...tween });
    held.channels.delete(event.property);
    if (!held.channels.size) this.#held.delete(event.layer);
    held.node.repaint();
  }
  clear() {
    this.#held.clear();
    this.#settled.clear();
    this.#deferred = undefined;
    this.#changes = [];
    this.#commit = [];
    this.#rollback = [];
  }
}
