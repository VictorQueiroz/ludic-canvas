import { rowLayoutY } from '../../virtual/row-motion.ts';
import type { HostNode } from '../nodes.ts';
import type { Tween } from '../motion/channel.ts';
import type { Origin, LayerSpace } from './origin.ts';

// A rejected end() must not become the starting point for an exit. Journal
// writes only on the surface and only within an armed subtree, not during
// measurement, native tile passes or unchanged command replay.
interface Entry {
  node: HostNode;
  pose?: HostNode['shown'];
  origin?: Origin;
  phase?: HostNode['phase'];
  armed: boolean;
  colors?: HostNode['shownColors'];
  timeline?: HostNode['retainedTimeline'];
  line?: HostNode['shownLine'];
  rects?: HostNode['shownRects'];
  rows?: import('../text-batch.ts').TextBatchContent;
  owned?: boolean;
  moving?: boolean;
}

function saveOrigin(origin: Origin, previous?: Origin) {
  const copy = previous ?? { x: 0, y: 0, scale: 1, now: 0 };
  copy.x = origin.x;
  copy.y = origin.y;
  copy.scale = origin.scale;
  copy.now = origin.now;
  copy.space = origin.space;
  copy.moveX = origin.moveX;
  copy.moveY = origin.moveY;
  copy.suppressed = origin.suppressed;
  copy.correction = origin.correction;
  copy.attachment = origin.attachment;
  copy.wrappers = origin.wrappers;
  copy.line = origin.line && Object.assign(copy.line ?? {}, origin.line);
  copy.scroll = origin.scroll && Object.assign(copy.scroll ?? {}, origin.scroll);
  return copy;
}

export class SurfaceJournal {
  readonly #pending: Entry[] = [];
  readonly #slots = new WeakMap<HostNode, Entry>();
  readonly #layers = new Map<HostNode, LayerSpace>();

  // A move can be enabled by the same commit that changes the box. Record
  // positions even for unarmed nodes, but only when they actually change.
  readonly #placed: HostNode[] = [];
  readonly #moves: { node: HostNode; key: 'moveX' | 'moveY'; tween?: Tween }[] = [];
  place(node: HostNode) {
    if (node.layoutX !== node.box.x || node.layoutY !== rowLayoutY(node)) this.#placed.push(node);
  }
  move(node: HostNode, key: 'moveX' | 'moveY', tween?: Tween) {
    this.#moves.push({ node, key, tween });
  }

  #branches?: HostNode[];
  begin(root: HostNode) {
    // Accept the entire replacement even when visibility or clipping
    // prunes a changed parent. Keep the previous branches on rejection.
    const pending = root.ctx.pendingBranches;
    this.#branches = pending?.size ? [...pending] : undefined;
  }

  track(node: HostNode, layer: LayerSpace) {
    this.#layers.set(node, layer);
  }

  // A scroller need not opt into exits to carry an exiting descendant.
  // Like visibility, its basis belongs to the accepted surface, never a
  // measurement, tile or rejected submission.
  readonly #scroll = new Map<Origin, Origin['scroll']>();
  scroll(
    origin: Origin,
    y: number | undefined,
    scale: number,
    layer: number | undefined,
    anchorShift?: number,
    across = false,
  ) {
    const prior = origin.scroll;
    if (y === undefined) {
      if (prior) this.#scroll.set(origin, undefined);
    } else if (
      !prior ||
      prior.y !== y ||
      prior.scale !== scale ||
      prior.layer !== layer ||
      prior.anchorShift !== anchorShift ||
      prior.across !== across
    ) {
      this.#scroll.set(origin, { y, scale, layer, anchorShift, across });
    }
  }

  readonly #visibility = new Map<Origin, boolean>();
  suppress(origin: Origin, suppressed: boolean) {
    // An unarmed ancestor can prune a whole armed subtree.
    if (!!origin.suppressed !== suppressed) this.#visibility.set(origin, suppressed);
  }

  stage(node: HostNode, armed = true) {
    let entry = this.#slots.get(node);
    if (!entry) this.#slots.set(node, (entry = { node, armed }));
    entry.armed = armed;
    this.#pending.push(entry);
    entry.pose = node.shown && Object.assign(entry.pose ?? {}, node.shown);
    entry.origin = node.shownOrigin && saveOrigin(node.shownOrigin, entry.origin);
    entry.colors = node.shownColors;
    entry.phase = node.phase && { ...node.phase };
    entry.moving = node.inMotion;
    entry.timeline = node.retainedTimeline;
    entry.line = node.shownLine;
    entry.rects = node.shownRects;
    entry.rows = node.batchRuns?.shown;
    entry.owned = node.batchRuns?.owned;
  }

  finish(accepted: boolean) {
    // Commit before rememberLayout snapshots the active channels for retirement.
    if (accepted) {
      for (const node of this.#placed) {
        node.layoutX = node.box.x;
        node.layoutY = rowLayoutY(node);
      }
      for (const { node, key, tween } of this.#moves) {
        if (tween) node.tweens.set(key, tween);
        else node.tweens.delete(key);
      }
    }
    this.#placed.length = this.#moves.length = 0;
    for (const entry of this.#pending) {
      const { node } = entry;
      if (node.destroyed) {
        this.#slots.delete(node);
        continue;
      }
      if (!accepted) {
        node.shown = entry.pose;
        node.shownOrigin = entry.origin;
        node.shownColors = entry.colors;
        node.phase = entry.phase;
        if (node.phase?.origin) node.phase.origin = entry.origin;
        const saved = node.shownLayout;
        if (saved?.revival) {
          // Retry from the suspended clock. Otherwise #draw shifts its
          // starting time again by the duration of the same interruption.
          node.phase = { ...saved.revival };
          node.tweens.clear();
          for (const [key, tween] of saved.tweens) node.tweens.set(key, { ...tween });
        }
        node.inMotion = !!entry.moving;
        node.retainedTimeline = entry.timeline;
        node.shownLine = entry.line;
        if (node.batchRuns) {
          node.batchRuns.shown = entry.rows;
          node.batchRuns.owned = !!entry.owned;
        }
        this.#slots.delete(node);
      } else if (!entry.armed) {
        node.shownLayout = undefined;
        node.shownRects = node.spareRects = node.shownLine = undefined;
        this.#slots.delete(node);
      } else if (!node.retained && node.shown) node.rememberLayout();
      if (node.shownRects !== entry.rects && (!accepted || entry.armed)) {
        // Alternate the packed buffers, never write over the accepted copy.
        node.spareRects = accepted ? entry.rects : node.shownRects;
        if (!accepted) node.shownRects = entry.rects;
      }
      entry.rows = entry.rects = entry.line = entry.phase = entry.colors = entry.timeline = undefined;
    }
    if (accepted && this.#branches) for (const parent of this.#branches) parent.releasePreviousChildren();
    this.#branches = undefined;
    if (accepted) for (const [node, layer] of this.#layers) node.ctx.timelines?.trackLayer(node, layer);
    if (accepted) for (const [origin, suppressed] of this.#visibility) origin.suppressed = suppressed;
    if (accepted) for (const [origin, basis] of this.#scroll) origin.scroll = basis;
    this.#scroll.clear();
    this.#visibility.clear();
    this.#pending.length = 0;
    this.#layers.clear();
  }
}
