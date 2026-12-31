import { present } from '../present.ts';
import type { Recording, RenderContext, TextureResource } from '../platform/contracts.ts';
import type { Box, HostNode } from './nodes.ts';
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
  layer?: object | undefined;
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
/** How far a node draws beyond its box, apart from its text and children. */
function reach({ type, props, hitLayer }: HostNode, scale: number) {
  const { style, hoverStyle, pressStyle } = props;
  // These are placed or sized by more than the box.
  if (hitLayer !== undefined || type === 'texts' || type === 'line' || style?.corners || style?.edges) return Infinity;
  if (hoverStyle?.glow || (pressStyle && 'glow' in pressStyle)) return Infinity;
  const glow = style?.glow;
  return glow ? ((glow.spread ?? 24) + Math.abs(glow.offsetY ?? 0)) * scale : 0;
}

function changing(node: HostNode) {
  return (
    node.type === 'rects' || // Column buffers can change without a React commit.
    !!node.props.editor ||
    node.hoverT !== Number(node.hovered && !node.props.disabled) ||
    node.pressT !== Number(node.pressed && !node.props.disabled) ||
    node.focusT !== Number(node.focused)
  );
}

// Allow only translations that preserve the exact Float32 command coordinates.
// Internal clips, glyph overhang, focus rings and effects need a fresh culling pass.
function canMove(nodes: HostNode[], start: number, count: number, clip: Box | undefined, dx: number, dy: number) {
  if (!clip || !count || !Number.isInteger(dx) || !Number.isInteger(dy)) return false;
  for (let i = start; i < start + count; i++) {
    const n = nodes[i];
    if (!n) return false;
    const s = n.props.style;
    if (
      n.hitLayer !== undefined ||
      n.type !== 'view' ||
      n.ctx.timelines?.values(n) ||
      s?.overflow === 'hidden' ||
      s?.glow ||
      s?.innerGlow ||
      s?.edges ||
      n.focusT ||
      s?.scale !== undefined ||
      n.props.hoverStyle ||
      n.props.pressStyle ||
      s?.translateX ||
      s?.translateY
    )
      return false;
    const { x, y, w, h } = n.abs;
    if (![x, y, x + dx, y + dy, n.box.x, n.box.y].every((v) => Number.isInteger(v) && Math.abs(v) < 2 ** 23))
      return false;
    if (
      Math.min(x, x + dx) < clip.x ||
      Math.min(y, y + dy) < clip.y ||
      Math.max(x, x + dx) + w > clip.x + clip.w ||
      Math.max(y, y + dy) + h > clip.y + clip.h
    )
      return false;
  }
  return true;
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
    const recording = frame.batch.recording;
    if (frame.nativeScrolling?.size) return false;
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
    if (frame.batch.innerGlow) inputs.push(frame.pointer?.[0], frame.pointer?.[1]);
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
    else if (node.type === 'line') {
      // Lines depend on the parent box; never replay them in a moved subtree.
      this.#changing++;
      const { from, to } = node.props;
      if (!this.#busy && from && to)
        (this.#current.lines ??= []).push({ node, x: from[0], y: from[1], u: to[0], v: to[1] });
    } else if (
      this.#current.visible.length === walk.now.visible ||
      style?.overflow === 'scroll' ||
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
    const { x, y, w, h } = node.abs;
    // What lies outside a clipping node's own box is never drawn.
    if (style?.overflow === 'hidden' || style?.overflow === 'scroll') Object.assign(extent, nothing());
    const around = reach(node, node.paintedScale);
    include(extent, x - around, y - around, x + w + around, y + h + around);
    const parent = present(walk.parent, 'enclosing walk');
    include(parent.extent, extent.left, extent.top, extent.right, extent.bottom);
    this.#walk = parent;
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

  #copy(span: Span, next: Space, from: Position) {
    const { space: old, length } = span;
    if (
      // A freshly placed layer may have identical local coordinates but new world geometry.
      old.armed !== next.armed ||
      old.layer !== next.layer ||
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
    // Nothing to copy but the nodes themselves, wherever they are.
    const blank = !this.#frame.disableCulling && hidden(old.clip, extent, 0, 0) && hidden(clip, extent, dx, dy);
    const clipMoved = !sameClip(old.clip, clip);
    if (!blank && (!current.recording || clipMoved)) return false;
    if (
      moved &&
      !blank &&
      (next.scale !== 1 ||
        this.#frame.dpr !== 1 ||
        !canMove(last.visible, from.visible, length.visible, next.clip, dx, dy))
    )
      return false;
    // A layer inside has a transform of its own, even where nothing of it shows.
    if (moved)
      for (let i = from.visible; i < from.visible + length.visible; i++)
        if (last.visible[i]?.hitLayer !== undefined) return false;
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
    if (!blank && !(moved ? recording?.replayMoved(from.commands, end, dx, dy) : recording?.replay(from.commands, end)))
      return false;
    for (let i = from.visible; i < from.visible + length.visible; i++) {
      const node = present(last.visible[i], 'recorded node');
      if (moved) {
        node.abs = { ...node.abs, x: node.abs.x + dx, y: node.abs.y + dy };
        if (node.shownOrigin) {
          if (node.shownLayout) this.#surface.stage(node);
          node.shownOrigin.x += dx;
          node.shownOrigin.y += dy;
        }
      }
      // A clip of the branch's own is empty here, wherever it moves.
      if (!node.clip || sameClip(node.clip, old.clip)) node.clip = clip;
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
