import type { RenderContext } from '../../platform/contracts.ts';
import type { AnimationSpec } from '../../motion/spec.ts';
import { springPath } from '../../scroll.ts';
import { seekPath } from '../../platform/scroll-steps.ts';
import type { HostNode } from '../nodes.ts';
import type { PaintedLayer } from '../presence/origin.ts';
import { horizontal, maxScroll, viewportOf } from '../scroll-axis.ts';

/** What is left of a scroll that needs no more input. Time is in milliseconds from where the region is. */
export interface ScrollPath {
  duration: number;
  /** Short enough for a cubic to follow the path between two samples. */
  step: number;
  at(t: number): number;
  /** Pixels per millisecond. */
  slope(t: number): number;
}
/** Device pixels for each pixel of the path. */
interface Placement {
  content: number;
  /** For each pixel between the ends, where the thumb stops. Zero without a thumb. */
  thumb: number;
  across: boolean;
}
export interface ScrollRun {
  path: ScrollPath;
  start: number;
  end: number;
  /** Everything between these offsets shows at some time. */
  range: { start: number; end: number };
  limit: number;
  across: boolean;
  content: number;
  thumb: number;
  /** Paint again only after the region has changed, not in every frame. */
  rests?: boolean;
  layer?: PaintedLayer;
  /** Where the frame being painted puts it. */
  placed?: Placement | undefined;
  /** What the host is playing, and how much of the path had passed at that time of the host's clock. */
  playing?: { placement: Placement; clock: number; passed: number };
}

/** Farther than this, the page would have to prepare too much content at once. */
const farthest = 6000;
const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
const same = (a: Placement, b: Placement) => a.content === b.content && a.thumb === b.thumb && a.across === b.across;

/** The path as cubics with its values and slopes at every sample, which a host can play by itself. */
export function pathFrames(path: ScrollPath, from: number, place: (offset: number) => number): AnimationSpec {
  const duration = path.duration - from;
  const count = Math.max(1, Math.ceil(duration / path.step));
  const h = duration / count;
  const samples = Array.from({ length: count + 1 }, (_, i) => {
    const t = from + i * h;
    // A path can pass the end of the thumb's track, where the thumb waits.
    const moves = place(path.at(t) + 1e-3) !== place(path.at(t) - 1e-3);
    const unit = moves ? (place(path.at(t) + 1e-3) - place(path.at(t) - 1e-3)) / 2e-3 : 0;
    return { value: place(path.at(t)), slope: path.slope(t) * unit };
  });
  return {
    type: 'keyframes',
    duration,
    frames: samples.map(({ value, slope }, i) => {
      const next = samples[i + 1];
      const change = next ? next.value - value : 0;
      if (!next || Math.abs(change) < 1e-6) return { offset: i / count, value };
      const third = h / 3 / change;
      return {
        offset: i / count,
        value,
        curve: { cubicBezier: [1 / 3, slope * third, 2 / 3, 1 - next.slope * third] },
      };
    }),
  };
}

/**
 * Lets the host play coasts, steps and springs back from an end. The page samples the same paths, so it
 * keeps the offset that the application, input and accessibility see.
 */
export class HostedScrolls {
  readonly #runs = new Map<HostNode, ScrollRun>();
  readonly #ids = new WeakMap<HostNode, { across: boolean; content: number; thumb: number }>();
  readonly #editors = new WeakMap<HostNode, { revision: number; present: boolean }>();
  #batch?: RenderContext;
  #accept: (() => void)[] = [];

  /** Whether this renderer can keep a region's content moving. */
  static plays({ animate, openLayer, patch }: RenderContext) {
    return !!animate && !!openLayer && !patch;
  }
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
  #path(node: HostNode): ScrollPath | undefined {
    if (
      node.retained ||
      node.scrollDriver ||
      // The application mounts these rows, and cannot know which ones a path will pass.
      node.props.scrollContent ||
      node.ctx.exits?.size ||
      node.ctx.motionPreferences?.reducedMotion ||
      viewportOf(node) <= 0 ||
      maxScroll(node) <= 0
    )
      return;
    const path = node.ctx.touchGlide?.path(node) ?? seekPath(node);
    // A host's own editor would need a surface as tall as everything that passes, which rarely fits in memory.
    return path && path.duration > 0 && !this.#hasEditor(node) ? path : undefined;
  }
  /** Follows a region after this frame has moved it, and before its content is chosen. */
  prepare(node: HostNode, now: number) {
    const held = this.#current(node);
    const offset = node.scrollY + node.overscrollY;
    const path = this.#path(node) ?? (node.overscrollY !== 0 ? this.#spring(node, now) : undefined);
    const end = path?.at(path.duration) ?? offset;
    if (
      path &&
      held &&
      near(held.path.at(now - held.start), offset) &&
      near(held.end, end) &&
      held.limit === maxScroll(node)
    )
      return;
    this.#drop(node);
    if (!path || Math.abs(end - offset) > farthest) return;
    let low = Math.min(offset, end);
    let high = Math.max(offset, end);
    for (let t = path.step; t < path.duration; t += path.step) {
      low = Math.min(low, path.at(t));
      high = Math.max(high, path.at(t));
    }
    let ids = this.#ids.get(node);
    const across = horizontal(node);
    // A layer that stays keeps its motion along the other axis.
    if (ids?.across !== across) {
      const id = node.ctx.nextNodeId ?? 0;
      node.ctx.nextNodeId = id + 2;
      this.#ids.set(node, (ids = { across, content: id + 1, thumb: id + 2 }));
    }
    const range = { start: low, end: high + viewportOf(node) };
    this.#runs.set(node, { path, start: now, end, range, limit: maxScroll(node), ...ids });
    node.scrollRenderRange = range;
  }
  #spring(node: HostNode, now: number) {
    return node.retained || node.props.scrollContent || node.ctx.exits?.size || this.#hasEditor(node)
      ? undefined
      : springPath(node, now);
  }
  #drop(node: HostNode) {
    const run = this.#runs.get(node);
    if (!run) return;
    if (node.scrollRenderRange === run.range) node.scrollRenderRange = undefined;
    this.#runs.delete(node);
  }
  get(node: HostNode) {
    return this.#runs.get(node);
  }
  /** A region that turned starts again, and nothing of its old motion counts. */
  #current(node: HostNode) {
    const run = this.#runs.get(node);
    return run?.across === horizontal(node) ? run : undefined;
  }
  begin(nodes: readonly HostNode[]) {
    this.#accept = [];
    for (const [node, run] of this.#runs) {
      run.placed = undefined;
      if (node.unmounted || !nodes.includes(node)) this.#drop(node);
    }
  }
  submit(batch: RenderContext, now: number, clock: number) {
    // Another renderer has none of this motion.
    if (batch !== this.#batch) for (const run of this.#runs.values()) delete run.playing;
    this.#batch = batch;
    // Painting takes a moment, and the host starts when the picture arrives.
    const late = clock - now > 0 && clock - now < 50 ? clock - now : 0;
    for (const run of this.#runs.values()) {
      const { placed: placement, path, limit } = run;
      if (!placement) {
        delete run.playing;
        continue;
      }
      if (run.playing && same(run.playing.placement, placement)) continue;
      const passed = Math.min(path.duration, Math.max(0, now - run.start) + late);
      if (passed === path.duration) continue;
      const property = placement.across ? 'translateX' : 'translateY';
      const play = (layer: number, place: (offset: number) => number) =>
        batch.animate?.({ layer, property, target: place(run.end), spec: pathFrames(path, passed, place) });
      play(run.content, (offset) => -offset * placement.content);
      if (placement.thumb) play(run.thumb, (offset) => Math.max(0, Math.min(limit, offset)) * placement.thumb);
      this.#accept.push(() => (run.playing = { placement, clock, passed }));
    }
  }
  accepted() {
    for (const accept of this.#accept) accept();
    this.#accept = [];
  }
  /** Where the host shows a region now, which can be ahead of the page's last frame. */
  shown(node: HostNode) {
    const run = this.#current(node);
    if (!run?.playing) return;
    const { clock, passed } = run.playing;
    const elapsed = (node.ctx.scheduler?.now() ?? clock) - clock;
    return run.path.at(Math.min(run.path.duration, passed + Math.max(0, elapsed)));
  }
  /** Moves the region there. The caller ends the motion, and input goes on from this offset. */
  catchUp(node: HostNode) {
    const offset = this.shown(node);
    if (offset === undefined) return;
    node.scrollY = Math.max(0, Math.min(maxScroll(node), offset));
    node.overscrollY = offset - node.scrollY;
    const run = this.#runs.get(node);
    if (run?.playing && run.layer) {
      const { across, content } = run.playing.placement;
      run.layer.held = { [across ? 'translateX' : 'translateY']: -offset * content };
    }
    this.#drop(node);
  }
}
