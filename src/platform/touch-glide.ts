import { sampleVector } from '../motion/sample.ts';
import type { HostNode } from '../runtime/nodes.ts';

type Placed = (owner: HostNode) => boolean;

const factor = (value?: number | { readonly value: number }) =>
  typeof value === 'number' ? value : (value?.value ?? 1);
const rate = 0.998;
const rest = 20; // logical pixels per second
const scale = (node: HostNode) => (node.layerBox ?? node.abs).h / node.box.h || 1;

function participates(node: HostNode) {
  return (
    node.props.touchMomentum &&
    node.props.style?.overflow === 'scroll' &&
    !node.scrollDriver &&
    (node.props.pointerEvents ?? 'auto') === 'auto' &&
    !node.props.disabled &&
    node.box.h > 0
  );
}

export function canGlide(node: HostNode) {
  if (!participates(node)) return false;
  // A release runs before paint, so the previous hit list can still include
  // descendants of a hidden Activity or a container which just stopped input.
  let opacity = 1;
  for (let n: HostNode | undefined = node; n; n = n.parent) {
    const style = n.props.style;
    if (n.unmounted || n.hidden || n.props.pointerEvents === 'none' || style?.display === 'none') return false;
    // The host may still be presenting a fully visible timeline over a
    // transparent model. Local timelines likewise override the base style.
    if (n.ctx.timelines?.holds(n)) continue;
    const presented = n.ctx.timelines?.values(n);
    const alpha = presented?.opacity ?? style?.opacity;
    const zoom = presented?.scale ?? style?.scale;
    opacity *= factor(alpha) * (n.props.disabled ? 0.45 : 1);
    if (
      n.paintedOpacity <= 0.003 ||
      n.paintedScale <= 0 ||
      opacity <= 0.003 ||
      factor(zoom) <= 0 ||
      factor(style?.scaleX) <= 0 ||
      factor(style?.scaleY) <= 0
    )
      return false;
  }
  return true;
}

function parentOf(node: HostNode) {
  for (let p = node; !p.props.modal && p.parent;) {
    p = p.parent;
    // Across distinct transformed layers the vertical axes need not agree.
    if (p.props.style?.overflow === 'scroll')
      return p.hitLayer === node.hitLayer && !p.scrollSeek && participates(p) ? p : undefined;
  }
}

/** One canvas release per root. Travel is sampled on the frame clock, not integrated per paint. */
export class TouchGlide {
  #node: HostNode;
  readonly #placed: Placed;
  readonly #speed: number;
  readonly #start: number;
  readonly #duration: number;
  #elapsed = 0;
  #travel = 0;
  #ratio = 1;
  private constructor(node: HostNode, speed: number, now: number, placed: Placed) {
    this.#placed = placed;
    this.#node = node;
    this.#speed = speed;
    this.#start = now;
    this.#duration = Math.log(rest / Math.abs(speed)) / Math.log(rate);
  }

  static release(node: HostNode, velocity: number, now: number, placed: Placed) {
    const speed = Math.max(-8000, Math.min(8000, velocity));
    if (
      !Number.isFinite(speed) ||
      Math.abs(speed) <= rest ||
      !canGlide(node) ||
      node.ctx.motionPreferences?.reducedMotion
    )
      return;
    node.ctx.touchGlide = new TouchGlide(node, speed, now, placed);
    node.ctx.invalidate();
  }

  interrupt(node: HostNode) {
    if (node.ctx.touchGlide !== this) return;
    for (let n: HostNode | undefined = this.#node; n; n = n.parent)
      if (n === node) {
        node.ctx.touchGlide = undefined;
        return;
      }
  }

  step(now: number) {
    const ctx = this.#node.ctx;
    if (ctx.touchGlide !== this) return;
    // Reading placement calls into the host. It may synchronously revoke
    // this coast or even install a replacement before returning.
    const visible = this.#node.hitLayer === undefined || this.#placed(this.#node);
    if (ctx.touchGlide !== this) return;
    if (!visible || ctx.motionPreferences?.reducedMotion || !canGlide(this.#node)) {
      ctx.touchGlide = undefined;
      return;
    }
    const elapsed = Math.min(this.#duration, now - this.#start);
    if (elapsed <= this.#elapsed) return;
    this.#elapsed = elapsed;
    const travel = sampleVector({ type: 'decay', rate }, [0], [0], elapsed, [this.#speed]).value[0]!;
    let delta = (travel - this.#travel) * this.#ratio;
    this.#travel = travel;
    while (delta) {
      const node = this.#node;
      const target = node.scrollY + delta;
      const max = Math.max(0, node.contentHeight - node.box.h);
      node.elastic = undefined;
      node.overscrollY = 0;
      node.scrollY = Math.max(0, Math.min(max, target));
      if (delta > 0 ? node.scrollY < max : node.scrollY > 0) break;
      // Pass only the unused distance. Never synthesize a wheel or write to a native viewport.
      const parent = parentOf(node);
      if (!parent) {
        ctx.touchGlide = undefined;
        return;
      }
      const ratio = scale(node) / scale(parent);
      this.#ratio *= ratio;
      delta = (target - node.scrollY) * ratio;
      this.#node = parent;
    }
    if (elapsed === this.#duration) ctx.touchGlide = undefined;
  }
}
