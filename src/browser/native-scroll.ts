import { held } from './field-carrier.ts';
import { spanMarks } from '../runtime/text-spans.ts';
import { nativeEdge } from './native-edge.ts';
import { selectedBreakWidth } from '../runtime/selection-break.ts';
import { resolveTreatments } from '../runtime/treatments.ts';
import { tweenRunning } from '../runtime/motion/channel.ts';
import { animationScale, motionDefaults } from '../runtime/motion/transition-spec.ts';
import { drawTime, movingDecoration } from '../runtime/motion/effects.ts';
import { indeterminate } from '../runtime/progress.ts';
import { HostNode, type Box } from '../runtime/nodes.ts';
import { horizontal, maxScroll, viewportOf } from '../runtime/scroll-axis.ts';
import { Painter, type PaintFrame } from '../runtime/paint.ts';
import type { ScrollPresentation, PresentationSize } from '../runtime/presentation.ts';
import { isNativeScrollCallback, type ScrollMode } from '../scroll.ts';
import type { NativeScrollInfo, ScrollDiagnostics } from '../platform/root-types.ts';
import { coverageBytes, planNativeTiles, shareOf, type NativeTilePlan } from './native-scroll-plan.ts';
import type { Tile, TileRaster } from './native-tiles.ts';
import { layerBounds, type PresentedTransforms } from '../platform/layer-geometry.ts';
import { labelOf } from '../runtime/semantics.ts';

interface PresentationReason {
  reason?: string;
  budget: boolean;
  culprit?: string;
}

interface RasterSnapshot {
  state: string;
  top: number;
  bottom: number;
}

interface Entry {
  node: HostNode;
  host: HTMLDivElement;
  viewport: HTMLDivElement;
  content: HTMLDivElement;
  edge?: ReturnType<typeof nativeEdge>;
  tiles: Map<number, Tile>;
  plan: NativeTilePlan;
  /** Which way it scrolled last. */
  heading: -1 | 0 | 1;
  offset: number;
  key: string;
  /** Per node, what its painted pixels depend on beyond the tree (interaction, image version, motion). */
  states: Map<HostNode, RasterSnapshot>;
  /** Last written styles, so an unchanged frame writes nothing to the DOM. */
  hostCss: string;
  contentHeight: number;
  viewportWidth: number;
  /** Tiles re-rasterized: why, for the diagnostics. */
  stats: RasterStats;
}
interface RasterStats {
  windowStart: number;
  full: number;
  partial: number;
  tiles: number;
  causes: Map<string, number>;
  /** The last complete one-second window. */
  last: { full: number; partial: number; tiles: number; causes: Record<string, number> };
}
const newStats = (now: number): RasterStats => ({
  windowStart: now,
  full: 0,
  partial: 0,
  tiles: 0,
  causes: new Map(),
  last: { full: 0, partial: 0, tiles: 0, causes: {} },
});
/** Thresholds behind the diagnostics' advice. */
export const SCROLL_ADVICE = {
  /** Nodes mounted in one scroll region before a VirtualList (only visible rows mount) pays off. */
  nodes: 400,
  /** Content heights, in viewports, before a VirtualList pays off. */
  viewports: 12,
  /** Tiles re-rasterized per second, per visible tile, before animated content should move out. */
  tilesPerVisibleTile: 2,
  /** Full re-rasters per second (content changes) before frequent state should move out. */
  fullPerSecond: 2,
};
/** The height of a tile that something else than the page draws. Low ones leave less of the budget on rows that
 * are cut off at the top and the bottom. See "What phase 3 found" in docs/THREADING.md. */
const APART_TILE = 128;
/** How many tiles beyond the nearest one to draw in a frame. */
const LATER = 2;
/** Pixels around a changed node that may show its effects (glow, focus ring, shadow). */
const EFFECT_MARGIN = 16;
const inside = (node: HostNode, ancestor: HostNode) => {
  for (let n: HostNode | undefined = node; n; n = n.parent) if (n === ancestor) return true;
  return false;
};
/** Positive area shared by the node, all ancestor clips and the target surface. */
function overlaps(node: HostNode, bounds: Box, abs = node.abs) {
  const clip = node.clip ?? bounds;
  return (
    Math.max(abs.x, clip.x, bounds.x) < Math.min(abs.x + abs.w, clip.x + clip.w, bounds.x + bounds.w) &&
    Math.max(abs.y, clip.y, bounds.y) < Math.min(abs.y + abs.h, clip.y + clip.h, bounds.y + bounds.h)
  );
}
const crosses = (a: Box, b: Box) =>
  Math.max(a.x, b.x) < Math.min(a.x + a.w, b.x + b.w) && Math.max(a.y, b.y) < Math.min(a.y + a.h, b.y + b.h);
const contains = (outer: Box, inner: Box) =>
  inner.x >= outer.x - 0.01 &&
  inner.y >= outer.y - 0.01 &&
  inner.x + inner.w <= outer.x + outer.w + 0.01 &&
  inner.y + inner.h <= outer.y + outer.h + 0.01;
const pointerHandlers = ['onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel'] as const;

const holdsEditor = (element: Element) =>
  element.matches('[data-ludic-editor]') || Boolean(element.querySelector('[data-ludic-editor]'));
/** Makes the elements of a region as large as their container, so that what is in them is placed as if they were not
 * there. Firefox forgets a field's history when `position` or `overflow` changes around it, so those stay. */
function shell({ host, viewport, content }: Entry) {
  for (let element: HTMLElement | null = content; element && element !== host; element = element.parentElement)
    Object.assign(element.style, { width: '100%', height: '100%', transform: '', pointerEvents: 'none' });
  Object.assign(host.style, { left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none' });
  viewport.style.scrollbarWidth = 'none';
  delete host.dataset.ludicScrollHost;
  delete viewport.dataset.ludicScroll;
  viewport.removeAttribute('tabindex');
  return host;
}

/** Browser-only adapter. Raster replay shares the owning root's renderer, tree and textures. */
export class NativeScrollManager implements ScrollPresentation {
  readonly container: HTMLElement;
  readonly options: {
    /** What draws tiles now. Without it every region scrolls in the canvas. */
    raster: () => TileRaster | undefined;
    /** Where layers that something else moves are now, which is not where they were painted. */
    presented?: ((nodes: readonly HostNode[]) => PresentedTransforms | undefined) | undefined;
    /** Ask for another frame. */
    request: () => void;
    /** Let text fields scroll between the tiles wherever native scrolling is required. */
    editors?: boolean;
    edge?: () => boolean;
    mode: ScrollMode;
    budget: number;
    ownedContext: boolean;
  };
  readonly active = new Set<HostNode>();
  readonly covered = new Set<HostNode>();
  readonly info: NativeScrollInfo = {
    regions: 0,
    tiles: 0,
    rasterBytes: 0,
    copiedTiles: 0,
    copyCallMs: 0,
    drawCalls: 0,
    submittedQuads: 0,
  };
  readonly #entries = new Map<HostNode, Entry>();
  readonly #retired: Entry[] = [];
  /** Tiles to release after the next paint. */
  #lingering: { rest: HTMLElement; tiles: Tile[] }[] = [];
  /** What is left of regions around a field that the user is in, and that cannot move yet. */
  #shells: HTMLElement[] = [];
  readonly #extentFailures = new WeakMap<
    HostNode,
    { height: number; viewport: number; width: number; measured: number; culprit?: string }
  >();
  /** Every scroll region seen by the last prepare, native or not, for scrollDiagnostics(). */
  #seen = new Map<HostNode, PresentationReason>();
  /** The node the last unsupported reason is about (an overlapping view, a slider, an editor…). */
  #culprit: HostNode | undefined;
  /** For an extent failure: what the browser measured and what reached past the content. */
  #extentNote: string | undefined;
  readonly #painter = new Painter();
  #rootPainter: Painter | undefined;
  readonly #viewport = { x: 0, y: 0, w: 0, h: 0 };
  #enabled = true;
  #destroyed = false;

  #raster: TileRaster | undefined;
  #generation = 0;

  constructor(container: HTMLElement, options: NativeScrollManager['options']) {
    this.container = container;
    this.options = options;
  }

  host(node: HostNode) {
    return this.#entries.get(node)?.host;
  }
  content(node: HostNode) {
    return this.#entries.get(node)?.content;
  }
  owns(node: HostNode) {
    return Boolean(this.ancestor(node));
  }
  ancestor(node: HostNode): HostNode | undefined {
    for (let n: HostNode | undefined = node; n; n = n.parent) if (this.active.has(n)) return n;
  }
  placement(node: HostNode) {
    const ancestor = this.ancestor(node);
    if (!ancestor) return;
    return { x: node.abs.x - ancestor.abs.x, y: node.abs.y - ancestor.abs.y + ancestor.paintedScrollY };
  }
  /** Whether there are regions that scroll while the page is busy. */
  get unattended() {
    return Boolean(this.#raster?.apart && this.active.size);
  }
  containsTarget(target: EventTarget | null) {
    return (
      target instanceof Element && Boolean(target.closest('[data-ludic-scroll]')) && this.container.contains(target)
    );
  }

  #unsupported(
    node: HostNode,
    painted: readonly HostNode[],
    hitList: readonly HostNode[],
    pixelSize: number,
    mode: ScrollMode,
    transforms: PresentedTransforms | undefined,
  ): string | undefined {
    this.#culprit = undefined;
    this.#extentNote = undefined;
    const blame = (culprit: HostNode, reason: string) => {
      this.#culprit = culprit;
      return reason;
    };
    if (!this.options.ownedContext) return 'a root-owned WebGL context';
    const failed = this.#extentFailures.get(node);
    if (
      failed &&
      failed.height === node.contentHeight &&
      failed.viewport === node.box.h &&
      failed.width === node.box.w
    ) {
      this.#culprit = undefined;
      this.#extentNote = `the browser measured ${failed.measured} px for ${Math.round(failed.height)} px of content${failed.culprit ? `: ${failed.culprit}` : ''}`;
      return 'content within the browser scrollable-height limit';
    }
    if (node.type !== 'view') return 'a View scrolling region';
    if (horizontal(node)) return 'a vertical scrolling region';
    if (node.props.onPress || node.props.focusable) return 'a separate pressable child';
    if (Math.abs(node.abs.w - node.box.w) > 0.01 || Math.abs(node.abs.h - node.box.h) > 0.01)
      return 'an unscaled scroll surface';
    if (!contains(this.#viewport, node.abs) || (node.clip && !contains(node.clip, node.abs)))
      return 'an unclipped scroll surface inside the canvas';
    for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
      if (ancestor.props.style?.overflow === 'scroll') return blame(ancestor, 'a top-level scrolling region');
      if (ancestor.props.style?.innerGlow?.followPointer)
        return blame(ancestor, 'canvas presentation for pointer lighting');
      if (
        ancestor.props.onWheel ||
        pointerHandlers.some((key) => ancestor.props[key] && !isNativeScrollCallback(ancestor.props[key]))
      )
        return blame(ancestor, 'browser-owned pointer and wheel gestures');
    }
    const editors = this.#raster?.apart || (this.options.editors && mode === 'native');
    const visit = (n: HostNode): string | undefined => {
      const blur = n.props.style?.backdropBlur ?? 0;
      if (blur > 0 && Number.isFinite(blur)) return blame(n, 'canvas presentation for backdrop blur');
      if (n.props.style?.innerGlow?.followPointer) return blame(n, 'canvas presentation for pointer lighting');
      if (n !== node && n.props.style?.overflow && n.props.style.overflow !== 'visible')
        return blame(n, 'content without nested scrolling or clipping');
      // Retired content can still require a paint fallback, but it no
      // longer owns an editor, hit surface or native event handlers.
      if (!n.unmounted) {
        if (n.props.editor && !editors) return blame(n, 'canvas presentation for native editors');
        if (n !== node && n.props.block) return blame(n, 'canvas presentation for blocking descendants');
        if (n.props.onHover && !n.props.onPress && !n.props.focusable)
          return blame(n, 'canvas presentation for hover-only targets without a native event surface');
        if (
          (n.props.onPress || n.props.focusable) &&
          (!(n.props.label ?? labelOf(n)).trim() ||
            ['region', 'dialog', 'listbox', 'tablist'].includes(n.props.role ?? ''))
        )
          return blame(n, 'labeled pressable controls with distinct button/option semantics');
        if (n.props.onWheel || pointerHandlers.some((key) => n.props[key] && !isNativeScrollCallback(n.props[key])))
          return blame(n, 'browser-owned pointer and wheel gestures');
      }
      for (const child of n.children)
        if (child instanceof HostNode) {
          const reason = visit(child);
          if (reason) return reason;
        }
    };
    const reason = visit(node);
    if (reason) return reason;
    const at = painted.indexOf(node);
    for (let i = at + 1; i < painted.length; i++) {
      const other = painted[i];
      if (!other || inside(other, node) || inside(node, other)) continue;
      // A clipped pane may still sample pixels just outside its own clip.
      // Expand the source region before intersecting it with the visible mask.
      const blur = other.props.style?.backdropBlur ?? 0;
      if (blur > 0 && Number.isFinite(blur)) {
        const pad = blur * other.paintedScale * 2 + 2 * pixelSize;
        const { x, y, w, h } = node.abs;
        if (
          overlaps(other, { x: x - pad, y: y - pad, w: w + 2 * pad, h: h + 2 * pad }, paintedBounds(other, pixelSize))
        ) {
          return blame(other, 'canvas presentation for overlapping backdrop samples');
        }
      }
      // Use the router's actual targets, including transparent cursor and role
      // surfaces. An input-disabled ancestor removes its children from this list.
      if (
        (overlaps(other, node.abs) && hitList.includes(other)) ||
        (paintsOverContent(other) && overlaps(other, node.abs, paintedBounds(other, pixelSize)))
      )
        return blame(other, 'a topmost, non-overlapping scroll surface');
      const shown = other.hitLayer === undefined ? undefined : transforms?.[other.hitLayer];
      if (!shown || !other.layerBox || !(hitList.includes(other) || paintsOverContent(other))) continue;
      const { x, y, w, h } = layerBounds(shown, other.layerBox);
      const extent = paintedBounds(other, pixelSize);
      const box = {
        x: x + extent.x - other.abs.x,
        y: y + extent.y - other.abs.y,
        w: w + extent.w - other.abs.w,
        h: h + extent.h - other.abs.h,
      };
      if (crosses(box, node.abs)) return blame(other, 'a topmost, non-overlapping scroll surface');
    }
  }

  /** The root's picture has the content again from the next paint on. */
  #clearTiles(entry: Entry) {
    const replaced = this.options.raster() !== this.#raster;
    if (this.#raster?.apart && !replaced && this.covered.has(entry.node) && !this.#destroyed) this.#linger(entry);
    else this.#raster?.release(entry.tiles.values());
    entry.tiles.clear();
    this.covered.delete(entry.node);
  }
  /** Draw the tiles over content rows [top, bottom) again; returns whether there were any. */
  #redraw(entry: Entry, top = -Infinity, bottom = Infinity) {
    let found = false;
    for (const [index, tile] of entry.tiles) {
      const offset = index * entry.plan.tileHeight;
      if (offset >= bottom || offset + entry.plan.tileHeight <= top) continue;
      found = true;
      if (this.#raster?.apart) tile.stale = true;
      else {
        this.#raster?.release([tile]);
        entry.tiles.delete(index);
      }
    }
    return found;
  }
  /** Follows a root that changes how it draws. Returns whether anything can draw tiles. */
  #connect() {
    const raster = this.options.raster();
    if (raster !== this.#raster) {
      for (const entry of this.#entries.values()) {
        this.#clearTiles(entry);
        entry.key = '';
      }
      this.#raster = raster;
    } else if (raster && raster.generation !== this.#generation) {
      for (const entry of this.#entries.values()) this.#redraw(entry);
    }
    this.#generation = raster?.generation ?? 0;
    return !!raster;
  }
  #retire(node: HostNode) {
    const entry = this.#entries.get(node);
    if (!entry) return;
    // The region may have turned since this surface was made.
    node.scrollY = Math.max(0, Math.min(node.scrollY, maxScroll(node)));
    entry.edge?.dispose();
    node.scrollDriver = undefined;
    node.scrollRenderRange = undefined;
    this.#clearTiles(entry);
    this.#entries.delete(node);
    this.active.delete(node);
    this.#retired.push(entry);
  }
  /** The picture that has this content again is not on the screen yet, so the tiles stay where they are. */
  #linger({ host, viewport, tiles }: Entry) {
    const rest = document.createElement('div');
    rest.setAttribute('aria-hidden', 'true');
    rest.style.cssText = `${host.style.cssText};pointer-events:none`;
    const content = document.createElement('div');
    content.style.cssText = `position:absolute;left:0;top:${-viewport.scrollTop}px;width:100%`;
    for (const { canvas } of tiles.values()) content.append(canvas);
    rest.append(content);
    this.container.prepend(rest);
    this.#lingering.push({ rest, tiles: [...tiles.values()] });
  }
  #create(node: HostNode, plan: NativeTilePlan): Entry {
    const host = document.createElement('div');
    host.dataset.ludicScrollHost = String(node.id);
    const viewport = document.createElement('div');
    viewport.dataset.ludicScroll = String(node.id);
    // The canvas holds the page's focus, and the library scrolls by key.
    viewport.tabIndex = -1;
    viewport.style.cssText =
      'position:relative;width:100%;height:100%;overflow-x:hidden;overflow-y:scroll;overflow-anchor:none;touch-action:pan-y pinch-zoom;overscroll-behavior-y:contain;pointer-events:auto;';
    // On screens with few pixels Chromium scrolls a transparent element in the page's thread unless asked not to.
    if (this.#raster?.apart) viewport.style.willChange = 'scroll-position';
    const content = document.createElement('div');
    // The scroll range is the content Ludic measured: contain paint so nothing inside (such as a tile placed from a
    // stale box) can make the browser's range taller and push the region off native.
    content.style.cssText = 'position:relative;width:100%;pointer-events:none;contain:paint';
    content.dataset.ludicScrollContent = '';
    let edge: Entry['edge'];
    const enabled = this.options.edge;
    if (enabled) {
      // Clip transformed overflow without extending the scrollable area.
      viewport.style.overscrollBehaviorY = 'none';
      const clip = document.createElement('div');
      clip.style.overflow = 'clip';
      clip.append(content);
      viewport.append(clip);
      edge = nativeEdge(viewport, content, () => this.#enabled && !document.hidden && enabled());
    } else viewport.append(content);
    host.append(viewport);
    // A field that stays over the canvas until the user leaves it has to stay above the tiles.
    const active = document.activeElement;
    const above = [...this.container.children].find((child) => child.contains(active));
    this.container.insertBefore(host, above ?? null);
    const entry: Entry = {
      node,
      host,
      viewport,
      content,
      edge,
      tiles: new Map(),
      plan,
      heading: 0,
      offset: node.scrollY,
      key: '',
      states: new Map(),
      hostCss: '',
      contentHeight: -1,
      viewportWidth: -1,
      stats: newStats(performance.now()),
    };
    this.#entries.set(node, entry);
    this.active.add(node);
    let representable = true;
    let fallbackOffset = node.scrollY;
    // The host may reattach the same node. Never route a queued write
    // from its previous mount into the new region.
    const driver: NonNullable<HostNode['scrollDriver']> = {
      setExtent: (height, viewportHeight) => {
        if (node.scrollDriver !== driver) return;
        // Only a real change touches the DOM: a write while iOS scrolls with momentum costs a style pass.
        if (entry.contentHeight === height && host.style.height === `${viewportHeight}px`) return;
        edge?.reset();
        if (representable) fallbackOffset = viewport.scrollTop;
        entry.contentHeight = height;
        content.style.height = `${height}px`;
        host.style.height = `${viewportHeight}px`;
        representable = Math.abs(viewport.scrollHeight - Math.max(height, viewport.clientHeight)) <= 1;
      },
      getOffset: () => (representable ? viewport.scrollTop : fallbackOffset),
      elasticOffset: edge?.current,
      setOffset: (offset) => {
        if (node.scrollDriver !== driver) return;
        edge?.reset();
        fallbackOffset = offset;
        if (representable) viewport.scrollTop = offset;
      },
    };
    node.scrollDriver = driver;
    return entry;
  }

  prepare(
    root: HostNode,
    nodes: readonly HostNode[],
    painter: Painter,
    frame: PaintFrame,
    size: PresentationSize,
    revision: number,
  ) {
    this.#rootPainter = painter;
    this.#viewport.w = size.cssWidth ?? size.width / size.dpr;
    this.#viewport.h = size.cssHeight ?? size.height / size.dpr;
    this.#seen.clear();
    const defaultMode = this.options.mode;
    for (const node of nodes)
      if (node.props.style?.overflow === 'scroll' && !node.unmounted && !node.hidden)
        this.#seen.set(node, {
          reason: node.props.scrollContent
            ? 'a layout extent without scrollContent'
            : (node.props.scrollMode ?? defaultMode) === 'canvas'
              ? 'scrollMode "canvas"'
              : undefined,
          budget: false,
        });
    const candidates = nodes.filter(
      (node) =>
        !node.props.scrollContent &&
        node.props.style?.overflow === 'scroll' &&
        (node.props.scrollMode ?? defaultMode) !== 'canvas',
    );
    const ready = this.#connect();
    if (!candidates.length || !ready) {
      for (const node of this.#entries.keys()) this.#retire(node);
      return false;
    }
    const painted = painter.measure(root, frame);
    const transforms = this.options.presented?.(painted);
    const wanted = new Set<HostNode>();
    const modal = painter.visible.findLast((node) => Boolean(node.props.modal));
    const apart = this.#raster?.apart;
    const pixelSize = frame.pixelSize ?? 1 / frame.dpr;
    const tileHeight = Math.min(apart ? APART_TILE : 384, Math.floor(size.height / frame.dpr));
    const regions = [];
    for (const node of candidates) {
      if (
        node.unmounted ||
        node.hidden ||
        node.props.disabled ||
        node.paintedOpacity <= 0.003 ||
        !painter.hitList.includes(node) ||
        !inside(node, modal ?? root) ||
        node.box.w <= 0 ||
        node.box.h <= 0 ||
        node.contentHeight <= node.box.h
      )
        continue;
      const mode = node.props.scrollMode ?? defaultMode;
      const reason = this.#unsupported(node, painted, painter.hitList, pixelSize, mode, transforms);
      const culprit = this.#culprit ? describe(this.#culprit) : this.#extentNote;
      const need = reason ? 0 : coverageBytes(node.box.w, node.box.h, node.contentHeight, frame.dpr, tileHeight);
      regions.push({ node, mode, reason, culprit, need });
    }
    let remaining = this.options.budget;
    for (const [index, { node, mode, reason, culprit }] of regions.entries()) {
      const existing = this.#entries.get(node);
      const moved = existing ? node.scrollY - existing.offset : 0;
      const heading = moved ? (moved > 0 ? 1 : -1) : (existing?.heading ?? 0);
      // Tiles far ahead must not take what another region needs for what it shows.
      const needs = regions.slice(index).flatMap((region) => (region.reason ? [] : region.need));
      const plan = reason
        ? undefined
        : planNativeTiles(
            node.box.w,
            node.box.h,
            node.contentHeight,
            node.scrollY,
            frame.dpr,
            tileHeight,
            apart ? shareOf(remaining, needs) : remaining,
            apart ? heading : undefined,
          );
      if (!plan) {
        const seen = this.#seen.get(node);
        if (seen) {
          seen.reason = reason ?? 'a scroll surface within the raster budget';
          seen.budget = !reason;
          if (reason && culprit) seen.culprit = culprit;
        }
        if (mode === 'native')
          throw new Error(`Native scrolling requires ${reason ?? 'a scroll surface within the raster budget'}`);
        continue;
      }
      wanted.add(node);
      remaining -= plan.bytes;
      const entry = existing ?? this.#create(node, plan);
      const a = node.abs;
      const hostCss = `position:absolute;left:${a.x}px;top:${a.y}px;width:${a.w}px;height:${a.h}px;overflow:hidden;pointer-events:auto;visibility:${this.#enabled ? 'visible' : 'hidden'};`;
      // Write only what changed: the browser owns the scroll (momentum, iOS bounce); a frame that rewrites
      // styles makes it restyle and relayout the scroller while the finger or momentum moves it.
      if (entry.hostCss !== hostCss) {
        entry.host.style.cssText = hostCss;
        entry.hostCss = hostCss;
      }
      if (entry.contentHeight !== node.contentHeight) {
        entry.content.style.height = `${node.contentHeight}px`;
        entry.contentHeight = node.contentHeight;
      }
      if (entry.viewportWidth !== a.w) {
        // Hide only classic scrollbar gutters outside the host. iOS overlay indicators remain native.
        entry.viewport.style.width = '100%';
        const gutter = entry.viewport.offsetWidth - entry.viewport.clientWidth;
        if (gutter) entry.viewport.style.width = `calc(100% + ${gutter}px)`;
        entry.viewportWidth = a.w;
      }
      if (!existing) entry.viewport.scrollTop = node.scrollY;
      if (Math.abs(entry.viewport.scrollHeight - node.contentHeight) > 1) {
        // Name what reaches past the content: the element whose box ends lowest.
        let culprit: string | undefined;
        let lowest = node.contentHeight + 1;
        const top = entry.viewport.getBoundingClientRect().top - entry.viewport.scrollTop;
        for (const element of entry.content.querySelectorAll<HTMLElement>(':scope > :not([data-ludic-scroll-tile])')) {
          const bottom = element.getBoundingClientRect().bottom - top;
          if (bottom > lowest) {
            lowest = bottom;
            culprit = `"${element.getAttribute('aria-label') ?? element.tagName.toLowerCase()}" ends at ${Math.round(bottom)} px`;
          }
        }
        this.#extentFailures.set(node, {
          height: node.contentHeight,
          viewport: node.box.h,
          width: node.box.w,
          measured: entry.viewport.scrollHeight,
          ...(culprit ? { culprit } : {}),
        });
        this.#retire(node);
        wanted.delete(node);
        remaining += plan.bytes;
        if (mode === 'native')
          throw new Error('Native scrolling requires content within the browser scrollable-height limit');
        continue;
      }
      node.scrollY = Math.max(0, Math.min(entry.viewport.scrollTop, node.contentHeight - node.box.h));
      const range = { start: plan.start, end: plan.end };
      if (node.scrollRenderRange?.start !== range.start || node.scrollRenderRange.end !== range.end)
        node.scrollRenderRange = range;
      if (entry.plan.tileHeight !== plan.tileHeight) this.#clearTiles(entry);
      Object.assign(entry, { plan, heading, offset: node.scrollY });
      // What the tiles show depends on the region's subtree (its revision), the ancestors' own props (inherited
      // text styles), its size and the frame's look. A change there repaints every tile; anything else repaints
      // only the tiles a changed node covers.
      let ancestors = '';
      for (let p = node.parent; p; p = p.parent) ancestors += `${p.propsRevision},`;
      const key = `${revision}/${node.revision}/${ancestors}/${node.box.w}/${node.box.h}/${node.contentHeight}/${frame.dpr}/${tileHeight}/${node.paintedOpacity}/${frame.textColor}/${frame.emphasisColor}/${frame.focusRing}/${frame.reducedMotion}/${frame.motion?.animationScale}`;
      const defaults = motionDefaults(frame.motion);
      const states = new Map<HostNode, RasterSnapshot>();
      const origin = node.abs.y - node.paintedScrollY;
      // Include overflowing children in every changing ancestor's footprint, in content
      // coordinates. Measure the final frame too, when a node stops animating.
      const scan = (n: HostNode, parent?: RasterSnapshot) => {
        const state = rasterState(n, frame, defaults);
        const tracked = state || entry.states.has(n);
        if (!tracked && !parent) {
          for (const child of n.children) if (child instanceof HostNode) scan(child);
          return;
        }
        const bounds = paintedBounds(n, 0, EFFECT_MARGIN);
        const span = {
          state,
          top: bounds.y - origin - EFFECT_MARGIN,
          bottom: bounds.y + bounds.h - origin + EFFECT_MARGIN,
        };
        for (const child of n.children) if (child instanceof HostNode) scan(child, span);
        if (parent) {
          parent.top = Math.min(parent.top, span.top);
          parent.bottom = Math.max(parent.bottom, span.bottom);
        }
        if (tracked) states.set(n, span);
      };
      scan(node);
      const stats = entry.stats;
      if (key !== entry.key) {
        const cause = !entry.key
          ? 'first paint'
          : entry.key.split('/')[1] !== String(node.revision)
            ? 'content'
            : 'size or look';
        if (entry.tiles.size) count(stats, 'full', cause);
        this.#redraw(entry);
        entry.key = key;
      } else {
        for (const [n, after] of states) {
          const before = entry.states.get(n);
          if (before?.state === after.state) continue;
          const state = after.state || before?.state || '';
          const cause =
            state.startsWith('t') || state.startsWith('v')
              ? 'animation'
              : state.startsWith('i')
                ? 'image'
                : 'interaction';
          const cleared = before && this.#redraw(entry, before.top, before.bottom);
          if (this.#redraw(entry, after.top, after.bottom) || cleared) count(stats, 'partial', cause);
        }
      }
      for (const [n, snapshot] of states) if (!snapshot.state) states.delete(n);
      entry.states = states;
      roll(stats, frame.now);
    }
    for (const node of [...this.#entries.keys()]) if (!wanted.has(node)) this.#retire(node);
    return true;
  }

  capture(frame: PaintFrame, size: PresentationSize) {
    this.info.copiedTiles = this.info.copyCallMs = this.info.drawCalls = this.info.submittedQuads = 0;
    const raster = this.#raster;
    let touched = false;
    try {
      for (const entry of this.#entries.values()) {
        for (const [index, tile] of entry.tiles)
          if (!entry.plan.indices.includes(index)) {
            raster?.release([tile]);
            entry.tiles.delete(index);
          }
      }
      if (!raster) return;
      for (const entry of this.#entries.values()) {
        const { node, plan } = entry;
        const first = Math.floor(node.scrollY / plan.tileHeight);
        const last = Math.ceil((node.scrollY + node.box.h) / plan.tileHeight) - 1;
        const away = (index: number) => Math.max(0, first - index, index - last);
        let later = raster.apart ? LATER : Infinity;
        for (const index of raster.apart ? plan.indices.toSorted((a, b) => away(a) - away(b)) : plan.indices) {
          const old = entry.tiles.get(index);
          if (old && !old.stale) continue;
          if (away(index) > 1 && later-- <= 0) {
            this.options.request();
            break;
          }
          const offset = index * entry.plan.tileHeight;
          const height = Math.min(entry.plan.tileHeight, entry.node.contentHeight - offset);
          touched = true;
          const tile = raster.draw(
            {
              width: Math.min(size.width, Math.ceil(entry.node.box.w * frame.dpr)),
              height: Math.min(size.height, Math.ceil(height * frame.dpr)),
              exact: { width: entry.node.box.w * frame.dpr, height: height * frame.dpr },
              time: drawTime(frame),
              batch: frame.batch,
              paint: (batch) => this.#painter.paintScrollContent(entry.node, { ...frame, batch }, offset, height),
            },
            old,
            this.info,
          );
          const { canvas } = tile;
          canvas.dataset.ludicScrollTile = String(index);
          canvas.setAttribute('aria-hidden', 'true');
          canvas.style.cssText = `position:absolute;pointer-events:none;left:0;top:${offset}px;width:${entry.node.box.w}px;height:${height}px`;
          this.info.copiedTiles++;
          if (!old) {
            // Under the fields and the controls.
            let next = entry.content.firstElementChild;
            while (next?.hasAttribute('data-ludic-scroll-tile')) next = next.nextElementSibling;
            entry.content.insertBefore(canvas, next);
          }
          entry.tiles.set(index, tile);
          entry.stats.tiles++;
        }
        // The root's picture holds the content until the tiles do. After that a missing tile stays empty.
        if (plan.indices.every((index) => away(index) > 0 || entry.tiles.get(index)?.shown)) this.covered.add(node);
      }
    } finally {
      if (touched) raster?.finish(size);
      this.info.regions = this.#entries.size;
      this.info.tiles = this.info.rasterBytes = 0;
      for (const entry of this.#entries.values())
        for (const tile of entry.tiles.values()) {
          this.info.tiles++;
          this.info.rasterBytes += tile.width * tile.height * 4;
        }
    }
  }
  /**
   * Every scroll region on screen: how it scrolls, what it costs and what would serve the user better. The
   * advice names where a VirtualList beats a ScrollArea, where native scrolling (iOS momentum and bounce) is
   * lost, and where content re-rasterizes while the user scrolls.
   */
  diagnostics(): ScrollDiagnostics[] {
    const out: ScrollDiagnostics[] = [];
    // The final root paint includes canvas-only regions even when prepare skipped
    // measurement. Its visibility list accounts for hidden and transparent ancestors.
    const visible = new Set(this.#rootPainter?.visible);
    for (const [node, seen] of this.#seen) {
      if (node.unmounted || !visible.has(node) || !overlaps(node, this.#viewport)) continue;
      out.push(regionDiagnostics(node, seen, this.#entries.get(node)));
    }
    return out;
  }
  afterPaint() {
    for (const entry of this.#retired.splice(0)) {
      // A hidden editor was not moved by the input system, and keeps its text and history.
      for (const element of [...entry.content.children])
        if (holdsEditor(element) && !held(element)) this.container.append(element);
      if (holdsEditor(entry.content)) this.#shells.push(shell(entry));
      else entry.host.remove();
    }
    this.#shells = this.#shells.filter((left) => {
      const needed = holdsEditor(left);
      if (!needed) left.remove();
      return needed;
    });
    for (const { rest, tiles } of this.#lingering.splice(0)) {
      if (this.#raster) this.#raster.release(tiles, () => rest.remove());
      else rest.remove();
    }
  }
  resetEdges() {
    for (const entry of this.#entries.values()) entry.edge?.reset();
  }
  setEnabled(enabled: boolean) {
    this.#enabled = enabled;
    for (const entry of this.#entries.values()) {
      if (!enabled) entry.edge?.reset();
      entry.host.style.visibility = enabled ? 'visible' : 'hidden';
      entry.host.style.pointerEvents = enabled ? 'auto' : 'none';
    }
  }
  destroy() {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#rootPainter = undefined;
    this.#seen.clear();
    for (const node of [...this.#entries.keys()]) this.#retire(node);
    this.afterPaint();
    for (const left of this.#shells.splice(0)) left.remove();
    Object.assign(this.info, {
      regions: 0,
      tiles: 0,
      rasterBytes: 0,
      copiedTiles: 0,
      drawCalls: 0,
      submittedQuads: 0,
      copyCallMs: 0,
    });
  }
}

/**
 * What a node's painted pixels depend on beyond the tree, as a short string ('' when nothing): interaction that
 * paints (hover with a hoverStyle, press with a pressStyle, focus), an image's version ("i…") or motion ("t…",
 * changing every frame while it moves).
 */
function rasterState(n: HostNode, frame: PaintFrame | undefined, defaults = motionDefaults(frame?.motion)): string {
  const now = frame?.now ?? performance.now();
  const moving =
    n.retained ||
    (indeterminate(n.props) && frame?.motion?.animationScale !== 0) ||
    movingDecoration(n, frame) ||
    n.phase ||
    n.inMotion ||
    (n.props.enter &&
      now - n.mountedAt <
        ((n.props.enter.delay ?? 0) +
          (n.props.enter.duration === 'platform' ? defaults.duration : (n.props.enter.duration ?? 420))) *
          (frame?.motion ? animationScale(frame.motion) : 1)) ||
    // Hover and press paint only through hoverStyle and pressStyle; a focus ring paints on any focused node.
    (Boolean(n.props.hoverStyle) && Math.abs(n.hoverT - Number(n.hovered && !n.props.disabled)) > 0.001) ||
    (Boolean(n.props.pressStyle) && Math.abs(n.pressT - Number(n.pressed && !n.props.disabled)) > 0.001) ||
    Math.abs(n.focusT - Number(n.focused)) > 0.001 ||
    [...n.tweens.values()].some((tween) => (frame ? tweenRunning(tween, now, defaults) : tween.spec !== undefined));
  let state = moving ? `t${now}` : '';
  // Track the sampled values, not the clock: snaps can share a timestamp and
  // idle bindings must not invalidate tiles every frame.
  const style = n.retained ? undefined : n.props.style;
  if (typeof style?.opacity === 'object') state += `vo${style.opacity.value};`;
  if (typeof style?.translateX === 'object') state += `vx${style.translateX.value};`;
  if (typeof style?.translateY === 'object') state += `vy${style.translateY.value};`;
  if (typeof style?.scaleX === 'object') state += `vsx${style.scaleX.value};`;
  if (typeof style?.scaleY === 'object') state += `vsy${style.scaleY.value};`;
  if (typeof style?.scale === 'object') state += `vs${style.scale.value};`;
  // Compare samples rather than time: a seek may reuse the current timestamp,
  // and paused timelines should not keep rasterizing unchanged tiles.
  const timeline = n.ctx.timelines?.values(n);
  if (timeline)
    state += `t[${timeline.opacity};${timeline.translateX};${timeline.translateY};${timeline.scale};${timeline.background}]`;
  // Selection is owned by input, not React. Its endpoints can change even at a fixed frame time.
  if (n.textSelection) state += `s${n.textSelection[0]}:${n.textSelection[1]};`;
  if (n.type === 'image' && frame) {
    const version = (src: unknown) => (typeof src === 'string' ? (frame.textures.version?.(src) ?? 0) : 0);
    state += `i${version(n.props.src)}.${version(n.props.src2)}`;
  }
  const hovered = n.hovered && Boolean(n.props.hoverStyle);
  const pressed = n.pressed && Boolean(n.props.pressStyle);
  if (hovered || pressed || n.focused) state += `${Number(hovered)}${Number(pressed)}${Number(n.focused)}`;
  return state;
}
function count(stats: RasterStats, kind: 'full' | 'partial', cause: string) {
  stats[kind]++;
  stats.causes.set(cause, (stats.causes.get(cause) ?? 0) + 1);
}
/** Close the one-second window the diagnostics read. */
function roll(stats: RasterStats, now: number) {
  if (now - stats.windowStart < 1000) return;
  stats.last = {
    full: stats.full,
    partial: stats.partial,
    tiles: stats.tiles,
    causes: Object.fromEntries(stats.causes),
  };
  stats.windowStart = now;
  stats.full = stats.partial = stats.tiles = 0;
  stats.causes.clear();
}

/** A node as a person would find it: its label, else the first text inside it; its type, id and box. */
function describe(n: HostNode) {
  let label = (n.props.label ?? labelOf(n) ?? '').trim();
  if (!label) {
    const visit = (m: HostNode): string => {
      if (m.unmounted) return '';
      if (m.type === 'text') return m.text.trim();
      for (const child of m.children)
        if (child instanceof HostNode) {
          const text = visit(child);
          if (text) return text;
        }
      return '';
    };
    label = visit(n);
  }
  const a = n.abs;
  const box = `at ${Math.round(a.x)},${Math.round(a.y)} ${Math.round(a.w)}x${Math.round(a.h)}`;
  return `${label ? `"${label.slice(0, 60)}" ` : ''}(${n.type} ${n.id} ${box})`;
}

/** Whether the node itself can cover pixels, independent of pointer handling. */
function paintsOverContent(n: HostNode) {
  if (n.type !== 'view') return true;
  const p = n.props;
  const style = p.style ?? {};
  return Boolean(
    n.focusT > 0 ||
    style.overflow === 'scroll' ||
    style.background ||
    n.recoveringColor('background') ||
    n.ctx.timelines?.values(n)?.background ||
    p.fill !== undefined ||
    p.progressBar ||
    p.progressRing ||
    (style.borderWidth ?? (style.borderColor ? 1 : 0)) > 0 ||
    style.shadow ||
    style.glow ||
    style.innerGlow ||
    p.hoverStyle?.glow ||
    p.pressStyle?.glow ||
    p.hoverStyle?.background ||
    p.pressStyle?.background,
  );
}

/** Conservative bounds for stacking and tile eviction. Tile ranges already include a safety margin. */
function paintedBounds(node: HostNode, pixelSize: number, margin = 0): Box {
  // Include both old and new hover states, so fading effects clear their outer pixels.
  const scale = node.paintedScale;
  const extra = node.focusT > 0 ? Math.max(0, 3 - margin) : 0;
  let left = node.abs.x - extra;
  let right = node.abs.x + node.abs.w + extra;
  let top = node.abs.y - extra;
  let bottom = node.abs.y + node.abs.h + extra;
  for (const glow of [node.props.style?.glow, node.props.hoverStyle?.glow, node.props.pressStyle?.glow]) {
    if (!glow) continue;
    const reach = (glow.spread ?? 24) * scale - margin;
    const offset = glow.offsetY ?? 0;
    const y = node.abs.y + (Number.isFinite(offset) ? offset * scale : 0);
    left = Math.min(left, node.abs.x - reach);
    right = Math.max(right, node.abs.x + node.abs.w + reach);
    top = Math.min(top, y - reach);
    bottom = Math.max(bottom, y + node.abs.h + reach);
  }
  const style = node.props.style;
  if (style?.edges) {
    const treatments = resolveTreatments(style, node.abs.w, node.abs.h, 0, scale);
    if (treatments) {
      const { overhang } = treatments;
      left -= overhang.left;
      right += overhang.right;
      top -= overhang.top;
      bottom += overhang.bottom;
    }
  }
  // Shaped glyphs may overflow both the line box and a constrained Yoga height.
  if (node.type === 'text') {
    const shadow = node.props.style?.shadow ? Math.max(1.5, node.textStyle().size * scale * 0.04) : 0;
    const shaped = node.shape(node.box.w);
    // Selected spaces and tall line boxes can paint outside the glyph ink.
    if (node.textSelection) {
      const [start, end] = node.textSelection;
      for (const [i, line] of shaped.selection.lines.entries()) {
        const gap = selectedBreakWidth(shaped.selection.lines, i, start, end);
        if (!gap && (line.end <= start || line.start >= end)) continue;
        left = Math.min(left, node.abs.x + line.x * scale);
        right = Math.max(right, node.abs.x + (line.x + line.width + gap) * scale);
        top = Math.min(top, node.abs.y + line.y * scale);
        bottom = Math.max(bottom, node.abs.y + (line.y + line.height) * scale);
      }
    }
    // Rounding to device pixels can move a background or a line by up to one.
    for (const mark of spanMarks(shaped, node.spanPaint() ?? [])) {
      left = Math.min(left, node.abs.x + mark.x * scale - pixelSize);
      right = Math.max(right, node.abs.x + (mark.x + mark.w) * scale + pixelSize);
      top = Math.min(top, node.abs.y + mark.y * scale - pixelSize);
      bottom = Math.max(bottom, node.abs.y + (mark.y + mark.h) * scale + pixelSize * 2);
    }
    for (const glyph of shaped.glyphs) {
      left = Math.min(left, node.abs.x + glyph.x0 * scale);
      right = Math.max(right, node.abs.x + glyph.x1 * scale);
      top = Math.min(top, node.abs.y + glyph.y0 * scale);
      bottom = Math.max(bottom, node.abs.y + glyph.y1 * scale + shadow);
    }
  }
  // Strokes use parent-relative endpoints, but a line's focus ring and other
  // effects still paint at its own layout box.
  const stroke = node.strokeBounds;
  if (stroke) {
    const strokeLeft = stroke.x - pixelSize;
    const strokeRight = stroke.x + stroke.w + pixelSize;
    const strokeTop = stroke.y - pixelSize;
    const strokeBottom = stroke.y + stroke.h + pixelSize;
    // An undecorated moving stroke should not dirty every tile back to its layout origin.
    const { style, pressStyle, hoverStyle, fill } = node.props;
    if (!style && !pressStyle && !hoverStyle && fill === undefined && !node.focused && node.focusT === 0)
      return { x: strokeLeft, y: strokeTop, w: strokeRight - strokeLeft, h: strokeBottom - strokeTop };
    left = Math.min(left, strokeLeft);
    right = Math.max(right, strokeRight);
    top = Math.min(top, strokeTop);
    bottom = Math.max(bottom, strokeBottom);
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** WebGPU has no native DOM surfaces. Report the canvas regions from the same root paint. */
export function webGPUScrollDiagnostics(visible: readonly HostNode[]): ScrollDiagnostics[] {
  const viewport = visible[0]?.abs;
  if (!viewport) return [];
  return visible
    .filter((node) => !node.unmounted && node.props.style?.overflow === 'scroll' && overlaps(node, viewport))
    .map((node) => regionDiagnostics(node, { reason: 'a WebGL root (WebGPU uses canvas scrolling)', budget: false }));
}

function regionDiagnostics(node: HostNode, seen: PresentationReason, entry?: Entry): ScrollDiagnostics {
  let nodes = 0,
    images = 0,
    animated = 0;
  const visit = (n: HostNode) => {
    if (n.unmounted) return;
    nodes++;
    if (n.type === 'image') images++;
    if (rasterState(n, undefined)?.startsWith('t')) animated++;
    for (const child of n.children) if (child instanceof HostNode) visit(child);
  };
  for (const child of node.children) if (child instanceof HostNode) visit(child);
  const viewport = viewportOf(node);
  const viewports = viewport > 0 ? node.contentHeight / viewport : 0;
  const visibleTiles = entry ? Math.max(1, Math.ceil(node.box.h / entry.plan.tileHeight) + 1) : 0;
  const raster = entry?.stats.last ?? { full: 0, partial: 0, tiles: 0, causes: {} };
  const advice: string[] = [];
  const native = Boolean(entry);
  const scrolls = node.contentHeight > viewport + 1;
  if (!native && scrolls)
    advice.push(
      `Scrolls on the canvas, without the browser's momentum and iOS bounce: native scrolling needs ${seen.reason ?? 'a supported browser root'}${seen.culprit ? `, and ${seen.culprit} prevents it` : ''}.`,
    );
  if (seen.budget || nodes > SCROLL_ADVICE.nodes || viewports > SCROLL_ADVICE.viewports)
    advice.push(
      `Prefer a VirtualList: ${nodes} nodes over ${viewports.toFixed(1)} viewports${seen.budget ? ' exceed the native raster budget' : ''}; a VirtualList mounts, lays out and rasterizes only the visible rows.`,
    );
  if (native && raster.tiles > SCROLL_ADVICE.tilesPerVisibleTile * visibleTiles) {
    const causes = Object.entries(raster.causes)
      .sort((a, b) => b[1] - a[1])
      .map(([cause, n]) => `${cause} ${n}`)
      .join(', ');
    advice.push(
      `Re-rasterizes ${raster.tiles} tiles a second (${causes}) while ${visibleTiles} are visible: move animated content (live images, pulses, flowing lines) out of the scroll region, or into a VirtualList row that unmounts when scrolled away.`,
    );
  }
  if (native && raster.full > SCROLL_ADVICE.fullPerSecond)
    advice.push(
      `Its content changes ${raster.full} times a second, repainting every tile: keep fast-changing state (timers, sliders, playback) outside the scroll region.`,
    );
  return {
    id: node.id,
    label: node.props.label ?? labelOf(node) ?? undefined,
    presentation: native ? 'native' : 'canvas',
    ...(native || !scrolls
      ? {}
      : {
          canvasReason: seen.reason ?? 'a supported browser root',
          ...(seen.culprit ? { culprit: seen.culprit } : {}),
        }),
    viewport: { width: node.box.w, height: node.box.h },
    contentHeight: node.contentHeight,
    viewports,
    nodes,
    images,
    animatedNodes: animated,
    tiles: entry?.tiles.size ?? 0,
    rasterBytes: entry ? [...entry.tiles.values()].reduce((sum, t) => sum + t.width * t.height * 4, 0) : 0,
    rasterPerSecond: raster,
    advice,
  };
}
