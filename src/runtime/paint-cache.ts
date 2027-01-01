import { present } from '../present.ts';
import type { Recording, RenderContext, TextureResource } from '../platform/contracts.ts';
import { intersect, layerBounds } from '../platform/layer-geometry.ts';
import type { Box, HostNode } from './nodes.ts';
import { sameContent, type PaintedLayer } from './presence/origin.ts';
import type { PaintFrame } from './paint.ts';

interface Position {
  commands: number;
  visible: number;
  hits: number;
  images: number;
}
const origin: Position = { commands: 0, visible: 0, hits: 0, images: 0 };
function offset(a: Position, b: Position, sign: number): Position {
  return {
    commands: a.commands + sign * b.commands,
    visible: a.visible + sign * b.visible,
    hits: a.hits + sign * b.hits,
    images: a.images + sign * b.images,
  };
}
interface ImageRequest {
  src: string;
  width: number;
  height: number;
  texture: TextureResource | undefined;
}
interface Lists {
  visible: HostNode[];
  hits: HostNode[];
  images: ImageRequest[];
}
interface Snapshot extends Lists {
  batch: RenderContext;
  /** Without one, only branches outside their clip are copied. */
  recording: Recording | undefined;
  lines?: { node: HostNode; x: number; y: number; u: number; v: number }[];
  frame: number;
  now: number;
  inputs: unknown[];
  root: object;
}
interface Space {
  armed: boolean;
  layer?: PaintedLayer | undefined;
  x: number;
  y: number;
  opacity: number;
  clip: Box | undefined;
  scale: number;
  input: boolean;
}
interface Span {
  parent: object;
  children: object;
  start: Position;
  length: Position;
  space: Space;
  still: boolean;
  extent: Extent;
}
/** Edges around everything a branch can draw. */
interface Extent {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Walk {
  parent?: Walk;
  now: Position;
  before: Position;
  previous?: object;
  children: object;
  changing: number;
  extent: Extent;
}

function sameClip(a?: Box, b?: Box) {
  return a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);
}

const nothing = (): Extent => ({ left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
function include(extent: Extent, left: number, top: number, right: number, bottom: number) {
  extent.left = Math.min(extent.left, left);
  extent.top = Math.min(extent.top, top);
  extent.right = Math.max(extent.right, right);
  extent.bottom = Math.max(extent.bottom, bottom);
}
// Covers focus rings, borders and the renderer's own antialiasing.
const margin = 8;
function hidden(clip: Box | undefined, extent: Extent, dx: number, dy: number) {
  // A clipping box outside the clip around it leaves an empty one.
  return !!clip && (clip.w <= 0 || clip.h <= 0 || outside(clip, extent, dx, dy));
}
function outside(clip: Box, { left, top, right, bottom }: Extent, dx: number, dy: number) {
  return (
    left + dx >= clip.x + clip.w + margin ||
    right + dx <= clip.x - margin ||
    top + dy >= clip.y + clip.h + margin ||
    bottom + dy <= clip.y - margin
  );
}
function inside(clip: Box | undefined, { left, top, right, bottom }: Extent, dx: number, dy: number) {
  return (
    !clip ||
    (left + dx >= clip.x && top + dy >= clip.y && right + dx <= clip.x + clip.w && bottom + dy <= clip.y + clip.h)
  );
}
/** The clip input uses for a node painted in the layer with this clip. */
function surfaceClip(layer: PaintedLayer | undefined, clip: Box | undefined) {
  const own = layer && clip ? layerBounds(layer.matrix, clip) : clip;
  return layer?.clip ? (own ? intersect(layer.clip, own) : layer.clip) : own;
}
/** The whole device pixels in a distance, if it is a number of them. */
function wholePixels(distance: number, dpr: number) {
  const pixels = Math.round(distance * dpr);
  return Math.abs(distance * dpr - pixels) < 1e-6 ? pixels : undefined;
}
/** How far a node draws beyond its box, apart from its text and children. */
function reach({ type, props, hitLayer }: HostNode, scale: number, layer: number | undefined) {
  const { style, hoverStyle, pressStyle } = props;
  // These are placed or sized by more than the box.
  if (hitLayer !== layer || type === 'texts' || type === 'line' || style?.corners || style?.edges) return Infinity;
  if (hoverStyle?.glow || (pressStyle && 'glow' in pressStyle)) return Infinity;
  const glow = style?.glow;
  return glow ? ((glow.spread ?? 24) + Math.abs(glow.offsetY ?? 0)) * scale : 0;
}

const scrolled = (node: HostNode, frame: PaintFrame) => [
  !!frame.nativeScrolling?.has(node),
  node.scrollY,
  node.overscrollY,
  node.scrollDriver?.elasticOffset?.(node.scrollY),
  node.scrollDriver,
  node.contentHeight,
  node.anchorShift,
  node.thumb?.rested,
];

function changing(node: HostNode) {
  return (
    node.type === 'rects' || // Column buffers can change without a React commit.
    !!node.props.editor ||
    node.hoverT !== Number(node.hovered && !node.props.disabled) ||
    node.pressT !== Number(node.pressed && !node.props.disabled) ||
    node.focusT !== Number(node.focused)
  );
}

/** Whether a node in a moved branch draws the same, only elsewhere. */
function movable(node: HostNode) {
  // A focus ring reaches outside the extent.
  return !node.focusT && !node.ctx.timelines?.values(node);
}

/**
 * Ranges are relative to the parent's start, so copying a branch after a sibling
 * changes length does not invalidate offsets inside that branch. Tokens tie each
 * range to the exact parent walk that produced it; skipped children cannot borrow
 * unrelated ranges after being hidden, detached or moved.
 */
export class PaintCache {
  readonly #surface: import('./presence/surface.ts').SurfaceJournal;
  constructor(surface: import('./presence/surface.ts').SurfaceJournal) {
    this.#surface = surface;
  }
  readonly #spans = new WeakMap<HostNode, Span>();
  readonly #regions = new Map<HostNode, readonly unknown[]>();
  #last?: Snapshot;
  #source?: Snapshot;
  #current!: Snapshot;
  #walk!: Walk;
  #changing = 0;
  #busy = false;

  #frame!: PaintFrame;
  #pending: ImageRequest[] = [];
  #read = 0;

  canRetain(stableImages: boolean) {
    const last = this.#last;
    if (!last?.recording || last.frame !== last.recording.frame || this.#busy || (!stableImages && last.images.length))
      return false;
    // Endpoints may change in place without a commit. Check only static lines;
    // animated ones already keep the root awake.
    if (last.lines)
      for (const { node, x, y, u, v } of last.lines) {
        const { from, to } = node.props;
        if (from?.[0] !== x || from[1] !== y || to?.[0] !== u || to[1] !== v) return false;
      }
    return true;
  }

  invalidate() {
    this.#last = undefined;
  }

  begin(frame: PaintFrame, root: HostNode, visible: HostNode[], hits: HostNode[]) {
    const last = this.#last;
    this.#last = this.#source = undefined;
    this.#pending = [];
    this.#read = 0;
    for (const [node, shown] of this.#regions) {
      if (!node.unmounted && scrolled(node, frame).every((value, i) => value === shown[i])) continue;
      this.#regions.delete(node);
      if (!node.unmounted) node.repaint();
    }
    const recording = frame.batch.recording;
    this.#frame = frame;
    const inputs = [
      frame.dpr,
      frame.pixelSize,
      frame.disableCulling,
      frame.focusRing,
      frame.textColor,
      frame.emphasisColor,
      frame.reducedMotion,
      frame.motion?.animationScale,
      root.ctx.textScale,
      root.ctx.nativeText,
      !!frame.batch.textRun,
      frame.fonts,
      ...frame.fonts.all(),
    ];
    if (
      last &&
      last.batch === frame.batch &&
      last.recording === recording &&
      (!recording || last.frame + 1 === recording.frame) &&
      frame.now >= last.now &&
      last.inputs.length === inputs.length &&
      inputs.every((v, i) => v === last.inputs[i])
    )
      this.#source = last;
    this.#current = {
      batch: frame.batch,
      recording,
      frame: recording?.frame ?? 0,
      now: frame.now,
      inputs,
      root: {},
      visible,
      hits,
      images: [],
    };
    this.#changing = 0;
    this.#busy = false;
    this.#walk = {
      before: origin,
      now: origin,
      previous: this.#source?.root,
      children: this.#current.root,
      changing: 0,
      extent: nothing(),
    };
    return true;
  }

  // Called only after uninterrupted paint. Recording.frame also guards a rejected submit.
  finish() {
    this.#last = this.#current;
    this.#source = undefined;
  }

  #position(): Position {
    const { recording, visible, hits, images } = this.#current;
    return { commands: recording?.position ?? 0, visible: visible.length, hits: hits.length, images: images.length };
  }

  enter(node: HostNode, space: Space) {
    const parent = this.#walk,
      now = this.#position();
    const span = this.#spans.get(node);
    const known = span && span.parent === parent.previous ? span : undefined;
    const before = known ? offset(parent.before, known.start, 1) : origin;
    const start = offset(now, parent.now, -1);
    if (known && parent.parent && known.still && !node.needsPaint && this.#copy(known, space, before)) {
      known.parent = parent.children;
      known.start = start;
      known.space = space;
      const { left, top, right, bottom } = known.extent;
      include(parent.extent, left, top, right, bottom);
      return true;
    }
    const extent = nothing();
    this.#walk = {
      parent,
      now,
      before,
      previous: known?.children,
      children: {},
      changing: this.#changing,
      extent,
    };
    this.#spans.set(node, {
      parent: parent.children,
      children: this.#walk.children,
      start,
      length: origin,
      space,
      still: false,
      extent,
    });
    node.needsPaint = false;
    return false;
  }

  /** The node being painted draws text this far from its corner, and `around` it. */
  text(x: number, y: number, width: number, height: number, around: number) {
    include(this.#walk.extent, x - around, y - around, x + width + around, y + height + around);
  }

  /** The node being painted hands its content to the browser: what is inside it holds no commands to copy. */
  detach() {
    this.#busy = true;
    this.#changing++;
    this.#walk.previous = undefined;
    this.#walk.children = {};
  }

  markChanging() {
    this.#changing++;
    this.#busy = true;
  }

  leave(node: HostNode) {
    const walk = this.#walk,
      span = present(this.#spans.get(node), 'entered span');
    // Bindings may snap without a React commit or a change of frame time.
    // Re-read them on traversal, but let the root retain a fully idle frame.
    const style = node.props.style;
    if (changing(node)) this.markChanging();
    // The pointer moves without a commit.
    else if (style?.innerGlow?.followPointer && this.#frame.batch.innerGlow) this.#changing++;
    else if (node.type === 'line') {
      // Lines depend on the parent box; never replay them in a moved subtree.
      this.#changing++;
      const { from, to } = node.props;
      if (!this.#busy && from && to)
        (this.#current.lines ??= []).push({ node, x: from[0], y: from[1], u: to[0], v: to[1] });
    } else if (
      this.#current.visible.length === walk.now.visible ||
      (style?.overflow === 'scroll' && !this.#rests(node)) ||
      typeof style?.opacity === 'object' ||
      typeof style?.translateX === 'object' ||
      typeof style?.translateY === 'object' ||
      typeof style?.scaleX === 'object' ||
      typeof style?.scaleY === 'object' ||
      typeof style?.rotate === 'object' ||
      typeof style?.scale === 'object'
    )
      this.#changing++;
    span.still = this.#changing === walk.changing;
    span.length = offset(this.#position(), walk.now, -1);
    const { extent } = walk;
    const { layer } = span.space;
    const { x, y, w, h } = node.layerBox ?? node.abs;
    // What lies outside a clipping node's own box is never drawn.
    if (style?.overflow === 'hidden' || style?.overflow === 'scroll') Object.assign(extent, nothing());
    const around = reach(node, node.paintedScale, layer?.id);
    include(extent, x - around, y - around, x + w + around, y + h + around);
    const parent = present(walk.parent, 'enclosing walk');
    include(parent.extent, extent.left, extent.top, extent.right, extent.bottom);
    this.#walk = parent;
  }

  /** Scrolling does not go through React. Remember what the region shows, unless its thumb is about to fade. */
  #rests(node: HostNode) {
    const { thumb } = node;
    if (thumb?.visible && thumb.rested !== undefined) return false;
    this.#regions.set(node, scrolled(node, this.#frame));
    return true;
  }

  image(src: string, width: number, height: number) {
    // A failed identity check or declined replay falls back to walking. Consume
    // the requests already made in paint order rather than asking twice.
    const pending = this.#pending[this.#read];
    let texture;
    if (pending && pending.src === src && pending.width === width && pending.height === height) {
      texture = pending.texture;
      this.#read++;
    } else texture = this.#frame.textures.get(src, width, height);
    this.#current.images.push({ src, width, height, texture });
    return texture;
  }

  /** The layer of a region that the host scrolls moves every frame. Its content stays the same. */
  #slides({ space: old, length }: Span, next: Space, from: Position) {
    const { layer } = next;
    if (!old.layer || !layer?.scrolls || !sameContent(old.layer, layer) || old.x !== next.x || old.y !== next.y)
      return false;
    for (let i = from.visible; i < from.visible + length.visible; i++) {
      const node = this.#source?.visible[i];
      // A clip inside was cut by the region's, so it cannot be moved.
      if (!node || node.hitLayer !== layer.id || !sameClip(node.clip, layer.clip)) return false;
    }
    return true;
  }

  #copy(span: Span, next: Space, from: Position) {
    const { space: old, length } = span;
    const slides = old.layer !== next.layer && this.#slides(span, next, from);
    if (
      // A freshly placed layer may have identical local coordinates but new world geometry.
      old.armed !== next.armed ||
      (old.layer !== next.layer && !slides) ||
      old.opacity !== next.opacity ||
      old.scale !== next.scale ||
      old.input !== next.input
    )
      return false;
    const last = this.#source,
      current = this.#current;
    if (!last) return false;
    const dx = next.x - old.x,
      dy = next.y - old.y;
    const moved = dx !== 0 || dy !== 0;
    const { clip } = next;
    const { extent } = span;
    const { layer } = next;
    const { dpr, disableCulling } = this.#frame;
    // Nothing to copy but the nodes themselves, wherever they are.
    const blank =
      !disableCulling &&
      ((hidden(old.clip, extent, 0, 0) && hidden(clip, extent, dx, dy)) ||
        (hidden(layer?.cull, extent, 0, 0) && hidden(layer?.cull, extent, dx, dy)));
    const clipMoved = !sameClip(old.clip, clip);
    if (!blank && (!current.recording || clipMoved)) return false;
    // Whole pixels keep every edge that was rounded to one. Adding them to a recorded 32-bit
    // coordinate rounds it at most once for each doubling of the coordinate, so errors do not add up.
    const [mx, my] = [wholePixels(dx, dpr), wholePixels(dy, dpr)];
    if (
      moved &&
      !blank &&
      (mx === undefined ||
        my === undefined ||
        // What crosses an edge may gain or lose primitives.
        ![clip, layer?.cull].every((edge) => inside(edge, extent, 0, 0) && inside(edge, extent, dx, dy)))
    )
      return false;
    const oldClip = surfaceClip(layer, old.clip),
      nextClip = surfaceClip(layer, clip);
    if (moved)
      for (let i = from.visible; i < from.visible + length.visible; i++) {
        const node = last.visible[i];
        // A layer inside has a transform of its own, even where nothing of it shows.
        if (!node || node.hitLayer !== layer?.id) return false;
        // The clip around this layer may already have cut a clip inside.
        if (!blank && (!movable(node) || (layer?.clip && !sameClip(node.clip, oldClip)))) return false;
      }
    if (length.images) {
      if (this.#read < this.#pending.length) return false;
      for (let i = from.images; i < from.images + length.images; i++) {
        const request = present(last.images[i], 'recorded image');
        const texture = this.#frame.textures.get(request.src, request.width, request.height);
        this.#pending.push({ ...request, texture });
        if (texture !== request.texture) return false;
      }
    }
    const { recording } = current;
    const position = recording?.position ?? 0;
    const end = from.commands + length.commands;
    if (
      !blank &&
      !(moved
        ? recording?.replayMoved(
            from.commands,
            end,
            mx ?? 0,
            my ?? 0,
            clip && [clip.x * dpr, clip.y * dpr, clip.w * dpr, clip.h * dpr],
          )
        : recording?.replay(from.commands, end))
    )
      return false;
    for (let i = from.visible; i < from.visible + length.visible; i++) {
      const node = present(last.visible[i], 'recorded node');
      if (slides && layer) {
        node.abs = layerBounds(layer.matrix, node.layerBox ?? node.abs);
        if (node.shownOrigin) {
          if (node.shownLayout) this.#surface.stage(node);
          node.shownOrigin.space = layer;
        }
      }
      if (moved) {
        const box = node.layerBox ?? node.abs;
        const next = { ...box, x: box.x + dx, y: box.y + dy };
        if (layer) node.layerBox = next;
        node.abs = layer ? layerBounds(layer.matrix, next) : next;
        if (node.shownOrigin) {
          if (node.shownLayout) this.#surface.stage(node);
          node.shownOrigin.x += dx;
          node.shownOrigin.y += dy;
        }
      }
      if (moved || clipMoved) {
        if (!node.clip || sameClip(node.clip, oldClip)) node.clip = nextClip;
        else {
          const [a, b, c, d] = layer?.matrix ?? [1, 0, 0, 1];
          node.clip = { ...node.clip, x: node.clip.x + a * dx + c * dy, y: node.clip.y + b * dx + d * dy };
        }
      }
      current.visible.push(node);
    }
    for (let i = from.hits; i < from.hits + length.hits; i++) current.hits.push(present(last.hits[i], 'recorded hit'));
    for (let i = from.images; i < from.images + length.images; i++)
      current.images.push(present(last.images[i], 'recorded image'));
    if (length.images) this.#read = this.#pending.length;
    // A translated branch changes descendant inputs. A compacted command
    // stream likewise cannot be addressed using old child offsets.
    const written = (recording?.position ?? 0) - position;
    if (moved || clipMoved || written !== length.commands) span.children = {};
    length.commands = written;
    extent.left += dx;
    extent.right += dx;
    extent.top += dy;
    extent.bottom += dy;
    return true;
  }
}
