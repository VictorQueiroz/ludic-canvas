import { scrollRouteVisible } from './scroll-visibility.ts';
import { sampleVector } from '../motion/sample.ts';
import type { ScrollPath } from '../runtime/motion/hosted-scrolls.ts';
import type { HostNode } from '../runtime/nodes.ts';
import { horizontal, isScroller, maxScroll, viewportOf } from '../runtime/scroll-axis.ts';

type Placed = (owner: HostNode) => boolean;

const rate = 0.998;
const rest = 20; // logical pixels per second
const scale = (node: HostNode) => viewportOf(node, node.layerBox ?? node.abs) / viewportOf(node) || 1;

function participates(node: HostNode) {
  return (
    (node.props.touchMomentum ?? node.ctx.touchMomentum) &&
    node.props.style?.overflow === 'scroll' &&
    !node.scrollDriver &&
    (node.props.pointerEvents ?? 'auto') === 'auto' &&
    !node.props.disabled &&
    viewportOf(node) > 0
  );
}

export function canGlide(node: HostNode) {
  if (!participates(node)) return false;
  return scrollRouteVisible(node, true);
}

function parentOf(node: HostNode) {
  for (let p = node; !p.props.modal && p.parent;) {
    p = p.parent;
    // A region across this axis does not take part. Across distinct
    // transformed layers the axes need not agree either.
    if (isScroller(p) && horizontal(p) === horizontal(node))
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

  /** Ends the coast where it shows. */
  stop() {
    const { ctx } = this.#node;
    if (ctx.touchGlide !== this) return;
    ctx.touchGlide = undefined;
    ctx.hostedScrolls?.catchUp(this.#node);
  }
  interrupt(node: HostNode) {
    if (node.ctx.touchGlide !== this) return;
    for (let n: HostNode | undefined = this.#node; n; n = n.parent)
      if (n === node) {
        this.stop();
        return;
      }
  }

  #travelAt(elapsed: number) {
    return sampleVector({ type: 'decay', rate }, [0], [0], elapsed, [this.#speed]).value[0] ?? 0;
  }
  /** The rest of this coast in a region, until it stops or arrives at an end. */
  path(node: HostNode): ScrollPath | undefined {
    if (node !== this.#node) return;
    const { scrollY } = node;
    const log = Math.log(rate);
    // Pixels per millisecond now, and the distance that a coast without an end has left.
    const speed = (this.#speed / 1000) * rate ** this.#elapsed * this.#ratio;
    const end = speed < 0 ? 0 : maxScroll(node);
    const at = (t: number) => scrollY + (speed * (rate ** t - 1)) / log;
    const arrival = Math.log(1 + ((end - scrollY) * log) / speed) / log;
    return {
      duration: Math.min(this.#duration - this.#elapsed, Number.isFinite(arrival) ? arrival : Infinity),
      step: 125,
      at,
      slope: (t) => speed * rate ** t,
    };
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
    const travel = this.#travelAt(elapsed);
    let delta = (travel - this.#travel) * this.#ratio;
    this.#travel = travel;
    while (delta) {
      const node = this.#node;
      const target = node.scrollY + delta;
      const max = maxScroll(node);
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
