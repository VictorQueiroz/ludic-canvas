import { present } from '../present.ts';
import { geometry, holdThumb } from '../runtime/scroll-thumb.ts';
import {
  intersect,
  layerBounds,
  overlapsPresentedClips,
  presentedOutline,
  subtract,
  unproject,
  type Point,
  type PresentedTransforms,
  type LayerTransform,
} from './layer-geometry.ts';
import { TooltipTracker } from './tooltip.ts';
import { canGlide, TouchGlide } from './touch-glide.ts';
import { VelocityTracker } from '../runtime/motion/velocity-tracker.ts';
import { HostNode, type Box } from '../runtime/nodes.ts';
import { interruptAncestorSeeks, scrollStep, stepTarget } from './scroll-steps.ts';
import { interruptScrollPath, setScrollPosition, wheelScroll } from '../scroll.ts';
import type { Painter } from '../runtime/paint.ts';
import { horizontal, isScroller, viewportOf } from '../runtime/scroll-axis.ts';
import type { UIPointerEvent, UIWheelEvent, WheelPhase } from '../runtime/types.ts';

export interface HostEvent {
  defaultPrevented: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}
export interface HostPointerEvent extends HostEvent {
  x: number;
  y: number;
  pointerId: number;
  pointerType: string;
  button: number;
  buttons: number;
  isPrimary?: boolean;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  timeStamp?: number;
}
export interface HostWheelEvent extends HostEvent {
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
  deltaZ: number;
  deltaMode: number;
  phase?: WheelPhase;
  momentumPhase?: WheelPhase;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  /** Scrolling past an end stretches (a trackpad on macOS or iOS); otherwise the offset clamps. */
  elastic?: boolean;
  /** One notch of a mouse wheel, which comes all at once. */
  notch?: boolean;
  /** The event's time, on the frame clock (performance.now in browsers). */
  timeStamp?: number;
  nativeScroll?: () => boolean;
}
export interface PointerSurface {
  /** Current layer-local to surface CSS transforms, composed through all ancestors. */
  presentedTransforms?(): PresentedTransforms | undefined;
  size(): { width: number; height: number };
  focusSurface(): void;
  setCursor(cursor: string): void;
  scheduler?: { now(): number };
  capturePointer(id: number): void;
  hasPointerCapture(id: number): boolean;
  releasePointer(id: number): void;
}
export interface NodePlace {
  box: Box;
  matrix: LayerTransform;
}
interface ScrollDrag {
  momentum: boolean;
  velocity?: VelocityTracker;
  node: HostNode;
  readonly startX: number;
  readonly startY: number;
  scroll: number;
  anchor?: number;
  moved: boolean;
  /** When the contact began, on its events' clock. */
  began?: number;
}
type PointerHandler = 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel';
export const pointerTarget = (n: HostNode) =>
  Boolean(
    n.props.role === 'link' || n.props.onPress || n.props.onPointerDown || n.props.onPointerMove || n.props.onPointerUp,
  );
export const inside = (n: HostNode, scope: HostNode | undefined): boolean => {
  if (!scope) return true;
  for (let p: HostNode | undefined = n; p; p = p.parent) if (p === scope) return true;
  return false;
};

/** Shared paint-order hit testing, pointer capture routing and wheel defaults. No platform globals. */
export class PointerRouter {
  protected readonly painter: Painter;
  protected readonly surface: PointerSurface;
  protected enabled = true;
  // Keep the previous scope for focus restoration. A commit can retire a
  // dialog before the next paint, so only route input to a surviving scope.
  protected paintedModal: HostNode | undefined;
  protected currentModal() {
    return this.painter.visible.findLast((n) => !n.unmounted && n.props.modal);
  }
  protected get modal() {
    return this.paintedModal?.unmounted ? this.currentModal() : this.paintedModal;
  }
  #thumb?: { node: HostNode; grip: number };
  #held?: HostNode;
  #activeTrack(node: HostNode) {
    return (
      node.thumb?.visible &&
      !node.unmounted &&
      (node.props.pointerEvents ?? 'auto') === 'auto' &&
      !node.scrollDriver &&
      !node.props.disabled
    );
  }
  protected trackAt(x: number, y: number, surface = this.surfaceAt(x, y)) {
    // Each scroll indicator paints after its children, so the last matching
    // ancestor on this hit path covers any inner indicators.
    let top: HostNode | undefined;
    for (let n = surface; n; n = n.parent) {
      if (!this.#activeTrack(n) || !this.contains(n, x, y)) continue;
      const point = this.#point(n, x, y);
      if (!point) continue;
      const { travel, extent, track } = geometry(n, point.box);
      const across = horizontal(n) ? point.box.h - point.y : point.box.w - point.x;
      if (travel > 0 && extent > 0 && across <= track) top = n;
    }
    return top;
  }
  #hold(next?: HostNode) {
    if (next === this.#held) return;
    holdThumb(this.#held, false);
    this.#held = next;
    holdThumb(next, true);
  }
  #moveThumb(x: number, y: number) {
    if (!this.#thumb) return;
    const { node, grip } = this.#thumb;
    if (node.unmounted || node.scrollDriver || !node.thumb) return;
    const point = this.#point(node, x, y);
    if (!point) return;
    interruptScrollPath(node);
    const { travel, extent, length } = geometry(node, point.box);
    const at = horizontal(node) ? point.x : point.y;
    if (travel > 0 && extent > 0) setScrollPosition(node, ((at - grip * length) * extent) / travel);
  }
  readonly tooltips = new TooltipTracker((error) => this.report(error));
  #pressedTooltip?: HostNode;
  readonly #hovered = new Set<HostNode>();
  #hoverRevision = 0;
  #starting: number | undefined;
  #pressed: HostNode | undefined;
  #capture: HostNode | undefined;
  #pointerId: number | undefined;
  readonly #tracker = new VelocityTracker();
  #lastEvent: HostPointerEvent | undefined;
  // Cancellation still belongs to the captured route if its layer vanishes.
  readonly #lastLocal = new Map<HostNode, { localX: number; localY: number; scaleX: number }>();
  #glideRoot?: HostNode['ctx'];
  #drag: ScrollDrag | undefined;
  #pointer: [number, number] | undefined;
  get pointerPosition() {
    return this.#pointer;
  }
  onPointer: (nx: number, ny: number) => void = () => {};
  onActivity: () => void = () => {};
  constructor(painter: Painter, surface: PointerSurface) {
    this.painter = painter;
    this.surface = surface;
  }
  #transforms: PresentedTransforms | undefined;
  #readingPresentation = false;
  #presentation() {
    // Nested input can arrive from the placement callback itself.
    if (this.#readingPresentation) return this.#transforms ?? this.painter.transforms;
    this.#readingPresentation = true;
    try {
      return this.surface.presentedTransforms?.() ?? this.painter.transforms;
    } finally {
      this.#readingPresentation = false;
    }
  }
  #readPresentation() {
    const route = this.#lastEvent;
    const transforms = this.#presentation();
    if (this.#lastEvent !== route) return false;
    this.#transforms = transforms;
    return true;
  }
  #paintedTrack(node: HostNode) {
    // Hidden subtrees keep old thumb state. Consult the latest hit list for
    // ancestor visibility and pointer policy, not the captured pointer position.
    if (!inside(node, this.modal) || !this.painter.hitList.includes(node)) return false;
    const { travel, extent, track } = geometry(node);
    if (!(travel > 0 && extent > 0 && track > 0)) return false;
    const presented = node.hitLayer !== undefined && this.#transforms;
    const box = presented ? node.layerBox : node.abs;
    if (!box) return false;
    const bounds = horizontal(node)
      ? { x: box.x, y: box.y + box.h - track, w: box.w, h: track }
      : { x: box.x + box.w - track, y: box.y, w: track, h: box.h };
    if (presented) return overlapsPresentedClips(node, bounds, presented);
    if (!node.clip) return true;
    const visible = intersect(node.clip, bounds);
    return visible.w > 0 && visible.h > 0;
  }
  #lostCapture() {
    if (this.#capture?.unmounted || this.#pressed?.unmounted || this.#drag?.node.unmounted) return true;
    if (this.#thumb && !this.#activeTrack(this.#thumb.node)) return true;
    if (this.#drag?.momentum && (!canGlide(this.#drag.node) || !this.painter.hitList.includes(this.#drag.node)))
      return true;
    const owner = this.#thumb?.node ?? this.#capture ?? (this.#drag?.momentum ? this.#drag.node : undefined);
    return owner !== undefined && !this.#placed(owner, this.#transforms);
  }
  readonly scrollPlaced = (owner: HostNode) => this.#placed(owner, this.#presentation());
  #placed(owner: HostNode, transforms: PresentedTransforms | undefined) {
    if (!transforms || owner.hitLayer === undefined) return true;
    for (let node: HostNode | undefined = owner; node?.hitLayer !== undefined; node = node.parent)
      if (node.hitLayer === node.id && !unproject(transforms[node.id], 0, 0)) return false;
    return true;
  }
  /** Resume ordinary hover after a different gesture owner releases the mouse. */
  protected resumeHoverAt(x: number, y: number) {
    if (this.enabled && this.#pointerId === undefined) this.#pointer = [x, y];
  }
  protected refreshPointer() {
    if (!this.#readPresentation()) return;
    if (this.#lostCapture() || (this.#thumb && !this.#paintedTrack(this.#thumb.node))) this.cancelPointer();
    if (this.enabled && this.#pointer && !this.#drag) this.hover(...this.#pointer);
  }
  pointerCancel(e: HostPointerEvent) {
    if (e.pointerId === this.#pointerId || e.pointerId === this.#starting) {
      this.pressedFocus = undefined;
      if (!this.#readPresentation()) return;
      this.cancelPointer(e);
    }
  }
  pointerLeave() {
    if (this.#pointerId === undefined) this.resetHover();
  }
  protected resetHover() {
    this.#hold();
    this.#pointer = undefined;
    this.#pressedTooltip = undefined;
    this.setHovered(new Set());
    this.tooltips.set(undefined);
  }
  isSurfaceOccupied(x: number, y: number): boolean {
    const { width, height } = this.surface.size();
    if (!this.enabled || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= width || y >= height)
      return false;
    this.#readPresentation();
    return Boolean(this.modal || this.surfaceAt(x, y));
  }
  report(error: unknown) {
    const report = this.painter.hitList[0]?.ctx.onError;
    if (report) report(error);
    else console.error('[ludic-canvas]', error);
  }
  call(callback: (() => void) | undefined) {
    try {
      callback?.();
    } catch (error) {
      this.report(error);
    }
  }
  #point(n: HostNode, x: number, y: number) {
    let box = n.abs;
    const matrix = n.hitLayer === undefined ? undefined : this.#transforms?.[n.hitLayer];
    if (this.#transforms && n.hitLayer !== undefined) {
      const point = unproject(matrix, x, y);
      if (!point || !n.layerBox) return;
      box = n.layerBox;
      x = point.x;
      y = point.y;
    }
    return { x: x - box.x, y: y - box.y, box, matrix };
  }
  /** Where a node is: its box in the layer it is drawn in, and that layer's way to the surface. */
  protected placeOf(n: HostNode): NodePlace {
    this.#readPresentation();
    const matrix = n.hitLayer === undefined ? undefined : this.#transforms?.[n.hitLayer];
    return matrix && n.layerBox ? { box: n.layerBox, matrix } : { box: n.abs, matrix: [1, 0, 0, 1, 0, 0] };
  }
  /** The corners of what shows of a node, in its own box as fractions. Empty when nothing does. */
  protected outlineOf(n: HostNode): [x: number, y: number][] {
    const { box, matrix } = this.placeOf(n);
    return presentedOutline(n, box, this.#transforms ?? {}).flatMap(({ x, y }): [number, number][] => {
      const point = unproject(matrix, x, y);
      return point ? [[(point.x - box.x) / (box.w || 1), (point.y - box.y) / (box.h || 1)]] : [];
    });
  }
  /** Whether something that takes presses itself lies over a part of a node. */
  protected covered(n: HostNode, boxOf: (n: HostNode) => Box): boolean {
    const box = boxOf(n);
    for (const over of this.#over(n)) {
      let { w, h, ...at } = intersect(boxOf(over), box);
      if (over.clip) ({ w, h } = intersect(over.clip, { ...at, w, h }));
      if (w > 0 && h > 0) return true;
    }
    return false;
  }
  /** The parts of a node, as polygons on the surface, where a press reaches it. */
  protected reachable(n: HostNode): Point[][] {
    const outline = (node: HostNode) => {
      const { box } = this.placeOf(node);
      if (this.#transforms && node.hitLayer !== undefined) return presentedOutline(node, box, this.#transforms);
      const { x, y, w, h } = node.clip ? intersect(node.clip, box) : box;
      return w > 0 && h > 0
        ? [
            { x, y },
            { x: x + w, y },
            { x: x + w, y: y + h },
            { x, y: y + h },
          ]
        : [];
    };
    let parts = [outline(n)].filter((part) => part.length);
    for (const over of this.#over(n)) {
      if (!parts.length) break;
      const cut = outline(over);
      parts = parts.flatMap((part) => subtract(part, cut));
    }
    return parts;
  }
  /** What takes presses itself and lies in front of a node, from the front. */
  #over(n: HostNode) {
    const nodes = this.painter.hitList;
    return nodes
      .slice(nodes.lastIndexOf(n) + 1)
      .filter((over) => pointerTarget(over) || over.props.editor || over.props.block || over.props.disabled)
      .reverse();
  }
  /** A point of the surface in a node's own layout pixels, through every layer around it. */
  protected pointIn(n: HostNode, x: number, y: number): [x: number, y: number] | undefined {
    const { box, matrix } = this.placeOf(n);
    const point = unproject(matrix, x, y);
    if (!point || !box.w || !box.h) return;
    return [((point.x - box.x) * n.box.w) / box.w, ((point.y - box.y) * n.box.h) / box.h];
  }
  #insideBox(n: HostNode, x: number, y: number) {
    const point = this.#point(n, x, y);
    return (
      !!point &&
      point.box.w > 0 &&
      point.box.h > 0 &&
      point.x >= 0 &&
      point.y >= 0 &&
      point.x <= point.box.w &&
      point.y <= point.box.h
    );
  }
  contains(n: HostNode, x: number, y: number): boolean {
    if (n.retained) return false;
    if (this.#transforms && n.hitLayer !== undefined) {
      if (n.destroyed || !inside(n, this.modal) || !this.#insideBox(n, x, y)) return false;
      // Test each clip in its own space; a rotated clip's bounding box is too large.
      for (let p = n.parent; p; p = p.parent) {
        const overflow = p.props.style?.overflow;
        if (overflow === 'hidden' || overflow === 'scroll') {
          if (!this.#insideBox(p, x, y)) return false;
        } else if (p.hitLayer === p.id && !this.#point(p, x, y)) return false;
      }
      return true;
    }
    const a = n.abs,
      c = n.clip;
    return (
      !n.destroyed &&
      inside(n, this.modal) &&
      a.w > 0 &&
      a.h > 0 &&
      x >= a.x &&
      y >= a.y &&
      x <= a.x + a.w &&
      y <= a.y + a.h &&
      (!c || (c.w > 0 && c.h > 0 && x >= c.x && y >= c.y && x <= c.x + c.w && y <= c.y + c.h))
    );
  }
  // Occupancy is separate from callback eligibility: disabled controls and block boxes
  // still reserve their geometry, and a wheel must never search through them for a sibling.
  surfaceAt(x: number, y: number): HostNode | undefined {
    if (!this.enabled) return;
    for (let i = this.painter.hitList.length - 1; i >= 0; i--) {
      const n = this.painter.hitList[i];
      if (n && this.contains(n, x, y)) return n;
    }
  }
  hit(x: number, y: number, predicate: (n: HostNode) => boolean, blockDisabled = true): HostNode | undefined {
    if (!this.enabled) return;
    for (let i = this.painter.hitList.length - 1; i >= 0; i--) {
      const n = this.painter.hitList[i];
      if (!n || !this.contains(n, x, y)) continue;
      const matches = predicate(n);
      if (!matches && !n.props.block && (!n.props.disabled || !blockDisabled)) continue;
      return matches && !n.props.disabled ? n : undefined;
    }
  }
  protected overlayTooltip(x: number, y: number, press = false) {
    if (!this.enabled || this.#lastEvent?.pointerType === 'touch') return;
    this.#pointer = [x, y];
    this.updateTooltip(x, y, press);
  }
  private updateTooltip(x: number, y: number, press = false) {
    let node = this.surfaceAt(x, y);
    while (node && inside(node, this.modal) && !node.props.tooltip) node = node.parent;
    if (node && !inside(node, this.modal)) node = undefined;
    if (press) this.#pressedTooltip = node;
    else if (node !== this.#pressedTooltip) this.#pressedTooltip = undefined;
    if (!node || node === this.#pressedTooltip) return this.tooltips.set(undefined);
    const matrix = node.hitLayer === undefined ? undefined : this.#transforms?.[node.hitLayer];
    const box = matrix && node.layerBox ? layerBounds(matrix, node.layerBox) : node.abs;
    this.tooltips.set({ text: node.props.tooltip ?? '', x: box.x, y: box.y, width: box.w, height: box.h });
  }
  hover(x: number, y: number) {
    if (!this.#thumb) this.#hold(this.trackAt(x, y));
    // Touch uses hover for control feedback, not hints. This also covers
    // stationary fingers when a paint moves a new control underneath them.
    if (this.#held || this.#thumb || this.#lastEvent?.pointerType === 'touch') this.tooltips.set(undefined);
    else this.updateTooltip(x, y);
    if (!this.enabled) return;
    const top = this.hit(x, y, (n) => pointerTarget(n) || Boolean(n.props.onHover));
    const path = new Set<HostNode>();
    for (let n = top; n && inside(n, this.modal); n = n.parent) if (pointerTarget(n) || n.props.onHover) path.add(n);
    this.setHovered(path);
    if (this.enabled) this.surface.setCursor(this.cursorAt(x, y));
  }
  /** The cursor at a point: the nearest explicit cursor, a pointer over anything pressable or the I-beam
   *  over a text box, inherited from ancestors as CSS's is, so a hover or drag target inside a control
   *  shows the control's cursor. */
  cursorAt(x: number, y: number): string {
    const top = this.hit(
      x,
      y,
      (n) =>
        pointerTarget(n) ||
        Boolean(n.props.onHover) ||
        n.props.cursor !== undefined ||
        n.props.role === 'textbox' ||
        Boolean(n.props.editor),
    );
    for (let n = top; n && inside(n, this.modal); n = n.parent) {
      if (n.props.cursor !== undefined) return n.props.cursor;
      if ((n.props.onPress || n.props.role === 'link') && !n.props.disabled) return 'pointer';
      if (n.props.role === 'textbox' || n.props.editor) return 'text';
    }
    return 'default';
  }
  setHovered(next: Set<HostNode>) {
    // Publish each transition before calling out. A handler may cancel and
    // synchronously establish a different contact (even on the same node).
    const revision = ++this.#hoverRevision;
    for (const n of this.#hovered)
      if (!next.has(n)) {
        this.#hovered.delete(n);
        n.hovered = false;
        this.onActivity();
        if (!n.unmounted) this.call(() => n.props.onHover?.(false));
        if (revision !== this.#hoverRevision) return;
      }
    for (const n of next)
      if (!this.#hovered.has(n) && !n.unmounted) {
        this.#hovered.add(n);
        n.hovered = true;
        this.onActivity();
        this.call(() => n.props.onHover?.(true));
        if (revision !== this.#hoverRevision) return;
      }
  }
  dispatchPointer(
    type: PointerHandler,
    target: HostNode | undefined,
    e: HostPointerEvent,
    capturedId = this.#pointerId,
  ): boolean {
    if (!target || target.destroyed || (target.retained && type !== 'onPointerCancel')) return false;
    const drag = this.#drag;
    const velocity = type === 'onPointerDown' || capturedId !== e.pointerId ? { x: 0, y: 0 } : this.#tracker.velocity();
    const [x, y] = [e.x, e.y];
    let stopped = false,
      prevented = false;
    const scope = type === 'onPointerCancel' ? this.paintedModal : this.modal;
    for (let n: HostNode | undefined = target; n && inside(n, scope); n = n.parent) {
      if (n.destroyed || (n.retained && type !== 'onPointerCancel')) break;
      const point = this.#point(n, x, y);
      const local = point
        ? {
            // Measure the presented local X axis, even after rotation.
            scaleX:
              (n.box.w ? point.box.w / n.box.w || 1 : 1) *
              (point.matrix ? Math.hypot(point.matrix[0], point.matrix[1]) : 1),
            localX: point.x / (point.box.w / n.box.w || 1),
            localY: point.y / (point.box.h / n.box.h || 1),
          }
        : type === 'onPointerCancel'
          ? this.#lastLocal.get(n)
          : undefined;
      if (!local) break;
      // A captured inline node may be promoted before the next event.
      if (target === this.#capture && type !== 'onPointerCancel') this.#lastLocal.set(n, local);
      const event: UIPointerEvent = {
        scaleX: local.scaleX,
        x,
        y,
        localX: local.localX,
        localY: local.localY,
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        velocityX: velocity.x,
        velocityY: velocity.y,
        shiftKey: e.shiftKey ?? false,
        ctrlKey: e.ctrlKey ?? false,
        altKey: e.altKey ?? false,
        metaKey: e.metaKey ?? false,
        button: e.button,
        buttons: e.buttons,
        preventDefault() {
          prevented = true;
          e.preventDefault();
        },
        stopPropagation() {
          stopped = true;
          e.stopPropagation();
        },
      };
      if (!n.props.disabled) {
        const callback = n.props[type];
        this.call(() => callback?.(event));
      }
      // A child can synchronously cancel this contact and capture another.
      // Don't deliver the old drag to handlers on the replacement's route.
      if (stopped || n === scope || (drag && drag !== this.#drag && type !== 'onPointerCancel')) break;
    }
    return prevented;
  }
  pointerMove(e: HostPointerEvent) {
    if (
      !this.enabled ||
      e.isPrimary === false ||
      this.#starting !== undefined ||
      (e.pointerType === 'touch' && this.#pointerId === undefined) ||
      (this.#pointerId !== undefined && e.pointerId !== this.#pointerId)
    )
      return;
    const [x, y] = [e.x, e.y];
    if (!this.#readPresentation()) return;
    if (this.#lostCapture()) return this.cancelPointer(e);
    this.#pointer = [x, y];
    this.#lastEvent = e;
    const drag = this.#drag;
    const r = this.surface.size();
    if (drag !== this.#drag || this.#lastEvent !== e) return;
    if (r.width && r.height) this.onPointer((x / r.width) * 2 - 1, (y / r.height) * 2 - 1);
    if (drag !== this.#drag || this.#lastEvent !== e) return;
    const time = this.#pointerId === e.pointerId ? this.#sample(e) : undefined;
    if (this.#lastEvent !== e) return;
    if (this.#thumb) {
      this.#moveThumb(x, y);
      return;
    }
    const prevented =
      this.dispatchPointer('onPointerMove', this.#capture ?? this.hit(x, y, pointerTarget), e) ||
      (this.#drag?.momentum && e.defaultPrevented);
    if (drag !== this.#drag || this.#lastEvent !== e) return;
    // A veto suppresses the release, not the drag's coordinate space,
    // bounds, capture checks or second-contact cancellation.
    if (this.#drag && prevented) delete this.#drag.velocity;
    if (this.#drag && !prevented) {
      if (!this.#drag.moved) this.#turnDrag(this.#drag, x, y, e.pointerType === 'touch');
      const { node } = this.#drag;
      const pulled = this.#pull(this.#drag, node, x, y);
      if (!pulled) return this.cancelPointer(e);
      const { by, distance, matrix } = pulled;
      if (distance > 8) {
        this.#drag.moved = true;
        if (this.#pressed) this.#pressed.pressed = false;
      }
      // The pull is already in layer-local coordinates under a presented transform.
      const box = this.#drag.momentum && matrix && node.layerBox ? node.layerBox : node.abs;
      const offset = this.#drag.scroll - by / (viewportOf(node, box) / viewportOf(node) || 1);
      if (time !== undefined) this.#drag.velocity?.addPosition(time, 0, offset);
      if (this.#drag.moved) {
        // A key or wheel can start another seek during capture. Reclaim
        // placement on every accepted move, even back inside the slop.
        interruptAncestorSeeks(node);
        node.scrollSeek = undefined;
        // Geometry corrections move the drag origin, not the sampled finger velocity.
        const corrected = offset + ((node.flowShift ?? 0) - (this.#drag.anchor ?? 0));
        if (this.#drag.momentum) setScrollPosition(node, corrected, this.#drag);
        else node.scrollY = corrected;
      }
    } else this.hover(x, y);
  }
  /** The contact's travel along a region's axis, in its layer's units, and its distance on the surface. */
  #pull({ startX, startY }: { startX: number; startY: number }, node: HostNode, x: number, y: number) {
    const across = horizontal(node);
    if (node.hitLayer === undefined || !this.#transforms) {
      const by = across ? x - startX : y - startY;
      return { by, distance: Math.abs(by), matrix: undefined };
    }
    const matrix = this.#transforms[node.hitLayer];
    const start = unproject(matrix, startX, startY),
      end = unproject(matrix, x, y);
    if (!matrix || !start || !end) return;
    const by = across ? end.x - start.x : end.y - start.y;
    const unit = across ? Math.hypot(matrix[0], matrix[1]) : Math.hypot(matrix[2], matrix[3]);
    return { by, distance: Math.abs(by) * unit, matrix };
  }
  /** A pull mostly across the touched region belongs to the nearest region around it on the other axis. */
  #turnDrag(drag: ScrollDrag, x: number, y: number, touch: boolean) {
    const from = drag.node;
    const along = this.#pull(drag, from, x, y);
    if (!along) return;
    for (let node = from; !node.props.modal && node.parent;) {
      node = node.parent;
      if (!isScroller(node) || horizontal(node) === horizontal(from)) continue;
      const across = this.#pull(drag, node, x, y);
      if (node.scrollDriver || node.props.disabled || !across) return;
      if (across.distance <= 8 || across.distance <= along.distance) return;
      if (from.ctx.pendingGlide === drag) delete from.ctx.pendingGlide;
      drag.node = node;
      drag.scroll = node.scrollY;
      drag.anchor = node.flowShift;
      const glides = touch && canGlide(node) && (!drag.momentum || drag.velocity !== undefined);
      drag.momentum = glides;
      if (glides) {
        // The contact has been moving toward this region since it began.
        drag.velocity = new VelocityTracker();
        if (drag.began !== undefined) drag.velocity.addPosition(drag.began, 0, drag.scroll);
        node.ctx.pendingGlide = drag;
      } else delete drag.velocity;
      return;
    }
  }
  protected beforePress() {}
  protected focusedControl(): HostNode | undefined {
    return undefined;
  }
  /**
   * The control of the latest press, if it already had focus. A press moves focus to the surface, but a dialog
   * it opens must return focus to this control: screen readers focus a control and then click it. Any other way
   * to open a dialog (a key, another control) forgets it.
   */
  protected pressedFocus: HostNode | undefined;
  protected interruptFocus(node: HostNode) {
    if (node.props.modal) return;
    interruptScrollPath(node.parent);
  }
  #stopGlide() {
    this.#glideRoot?.touchGlide?.stop();
  }
  protected interruptTouch(e: Pick<HostPointerEvent, 'pointerType' | 'pointerId'>) {
    this.#stopGlide();
    if (
      e.pointerType !== 'touch' ||
      (!this.#drag?.momentum && this.#starting === undefined) ||
      e.pointerId === (this.#pointerId ?? this.#starting)
    )
      return false;
    // A second contact belongs to pinch handling. Never launch from the first one.
    this.cancelPointer();
    return true;
  }
  pointerDown(e: HostPointerEvent) {
    if (this.interruptTouch(e)) return;
    if (
      !this.enabled ||
      e.isPrimary === false ||
      e.button !== 0 ||
      this.#pointerId !== undefined ||
      this.#starting !== undefined
    )
      return;
    const [x, y] = [e.x, e.y];
    this.#lastEvent = e;
    const ctx = e.pointerType === 'touch' ? this.painter.hitList[0]?.ctx : undefined;
    const resolving: { interrupted?: Set<HostNode> } = {};
    if (ctx) {
      this.#starting = e.pointerId;
      ctx.pendingGlide = resolving;
    }
    try {
      this.beforePress();
      if (!this.enabled || this.#lastEvent !== e || !this.#readPresentation()) return;
    } finally {
      if (ctx?.pendingGlide === resolving) delete ctx.pendingGlide;
      if (this.#lastEvent === e) this.#starting = undefined;
    }
    // Surface focus can dispatch blur, tooltip dismissal and hover changes
    // before pointerdown. Reserve velocity before any of those callbacks.
    const initial =
      e.pointerType === 'touch' ? this.hit(x, y, (n) => n.props.style?.overflow === 'scroll', false) : undefined;
    interruptScrollPath(initial);
    // The contact is for what it stopped, where it stopped.
    if (initial?.ctx.hostedScrolls && !this.#readPresentation()) return;
    if (initial && canGlide(initial)) {
      this.#starting = e.pointerId;
      this.#drag = {
        node: initial,
        startX: x,
        startY: y,
        scroll: initial.scrollY,
        moved: false,
        momentum: true,
        velocity: new VelocityTracker(),
      };
      if (!resolving.interrupted || ![...resolving.interrupted].some((n) => inside(initial, n)))
        initial.ctx.pendingGlide = this.#drag;
    }
    const focused = this.focusedControl();
    this.pressedFocus = undefined;
    this.surface.focusSurface();
    if (!this.enabled || this.#lastEvent !== e) return;
    this.onActivity();
    if (!this.enabled || this.#lastEvent !== e) return;
    this.#pointer = [x, y];
    this.updateTooltip(x, y, true);
    // Dismissing a hint can synchronously disable or destroy the input.
    if (!this.enabled || this.#lastEvent !== e) return;
    this.hover(x, y);
    if (!this.enabled || this.#lastEvent !== e) return;
    this.#starting = undefined;
    if (this.#held) {
      this.#dropDrag();
      const node = this.#held;
      node.ctx.hostedScrolls?.catchUp(node);
      const point = this.#point(node, x, y);
      if (!point) return;
      const { start, length } = geometry(node, point.box);
      const offset = (horizontal(node) ? point.x : point.y) - start;
      this.#thumb = { node, grip: offset >= 0 && offset <= length ? offset / length : 0.5 };
      this.#pointerId = e.pointerId;
      this.#moveThumb(x, y);
      if (this.enabled && this.#pointerId === e.pointerId) this.surface.capturePointer(e.pointerId);
      return;
    }
    const target = this.hit(x, y, pointerTarget);
    const scroller = this.hit(x, y, (n) => n.props.style?.overflow === 'scroll', false);
    if (scroller !== initial) interruptScrollPath(scroller);
    this.#pointerId = e.pointerId;
    this.#capture = target;
    if (target) target.pointerHeld = true;
    this.#lastLocal.clear();
    this.#tracker.reset();
    const time = this.#sample(e);
    if (time === undefined) return;
    // Recheck the route after callbacks. A new region must not inherit a
    // release from a contact that started somewhere else.
    if (this.#drag && (scroller !== initial || !canGlide(this.#drag.node))) this.#dropDrag();
    if (!this.#drag && scroller && !scroller.scrollDriver && e.pointerType !== 'mouse') {
      this.#drag = { node: scroller, startX: x, startY: y, scroll: scroller.scrollY, moved: false, momentum: false };
    }
    const drag = this.#drag;
    const prevented = this.dispatchPointer('onPointerDown', target, e);
    if (!this.enabled || this.#pointerId !== e.pointerId || this.#drag !== drag) return;
    if (!prevented && (target?.props.onPress || target?.props.role === 'link')) {
      this.#pressed = target;
      target.pressed = true;
      if (target === focused) this.pressedFocus = target;
    }
    if (drag) {
      if (prevented || (drag.momentum && e.defaultPrevented)) this.#dropDrag();
      else {
        drag.scroll = drag.node.scrollY;
        drag.anchor = drag.node.flowShift;
        drag.began = time;
        drag.velocity?.addPosition(time, 0, drag.scroll);
      }
    }
    this.surface.capturePointer(e.pointerId);
  }
  protected press(node: HostNode) {
    if (node !== this.pressedFocus) this.pressedFocus = undefined;
    if (node.props.role === 'link') this.call(() => node.props.onPress?.({ preventDefault() {} }));
    else this.call(node.props.onPress);
  }
  pointerUp(e: HostPointerEvent) {
    if (e.pointerId === this.#starting) return this.cancelPointer(e, false);
    if (e.pointerId !== this.#pointerId || e.button !== 0) return;
    if (!this.#readPresentation()) return;
    if (this.#lostCapture()) return this.cancelPointer(e);
    if (this.#thumb) {
      const thumb = this.#thumb;
      this.#moveThumb(e.x, e.y);
      if (this.#thumb !== thumb) return;
      this.cancelPointer(e, false);
      if (e.pointerType === 'mouse') {
        this.#pointer = [e.x, e.y];
        this.hover(e.x, e.y);
      }
      return;
    }
    const [x, y] = [e.x, e.y],
      pressed = this.#pressed,
      dragged = this.#drag?.moved;
    const time = this.#sample(e);
    if (time === undefined) return;
    const drag = this.#drag;
    const prevented = this.dispatchPointer('onPointerUp', this.#capture, e);
    if (this.#pointerId !== e.pointerId || this.#drag !== drag) return;
    if (
      !prevented &&
      !e.defaultPrevented &&
      dragged &&
      drag?.velocity &&
      drag.node.ctx.pendingGlide === drag &&
      e.pointerType === 'touch'
    ) {
      const { node, velocity } = drag;
      const now = present(node.ctx.scheduler, 'root scheduler').now();
      if (this.#drag !== drag || this.#pointerId !== e.pointerId) return;
      if (node.ctx.pendingGlide === drag) {
        this.#glideRoot = node.ctx;
        TouchGlide.release(node, velocity.releaseY(time, 90), now, this.scrollPlaced);
        if (this.#drag !== drag) return;
      }
    }
    this.cancelPointer(e, false);
    if (!prevented && !dragged && pressed && !pressed.destroyed && this.hit(x, y, pointerTarget) === pressed)
      this.press(pressed);
    else this.pressedFocus = undefined;
  }
  #sample(e: HostPointerEvent) {
    const route = this.#lastEvent;
    const time = e.timeStamp ?? this.surface.scheduler?.now() ?? this.#drag?.node.ctx.scheduler?.now() ?? 0;
    if (route !== this.#lastEvent) return;
    this.#tracker.addPosition(time, e.x, e.y);
    return time;
  }
  #dropDrag() {
    const drag = this.#drag;
    if (drag && drag.node.ctx.pendingGlide === drag) delete drag.node.ctx.pendingGlide;
    this.#drag = undefined;
  }
  cancelPointer(event = this.#lastEvent, dispatch = true) {
    if (dispatch) this.#stopGlide();
    // Relinquish the old route before a callback can destroy the root,
    // synchronously cancel again, or take capture for another contact.
    const id = this.#pointerId;
    const target = this.#capture;
    const thumb = this.#thumb;
    this.#thumb = undefined;
    this.#starting = undefined;
    this.#pointerId = undefined;
    if (target) target.pointerHeld = false;
    this.#capture = undefined;
    if (this.#pressed) this.#pressed.pressed = false;
    this.#pressed = undefined;
    this.#dropDrag();
    this.#lastEvent = undefined;
    if (id !== undefined && this.surface.hasPointerCapture(id) && this.#pointerId !== id)
      this.surface.releasePointer(id);
    if (!this.#lastEvent && (thumb || (event && event.pointerType !== 'mouse'))) this.resetHover();
    if (dispatch && !thumb && event) this.dispatchPointer('onPointerCancel', target, event, id);
    if (this.#pointerId === undefined) this.#lastLocal.clear();
  }
  wheel(e: HostWheelEvent) {
    if (!this.#readPresentation()) return;
    const deltaMode = e.deltaMode;
    const [x, y] = [e.x, e.y];
    const target = this.surfaceAt(x, y);
    if (!target) return;
    this.onActivity();
    // Freeze this route: callbacks may unmount nodes or change the tree.
    const path: HostNode[] = [];
    for (let n: HostNode | undefined = target; n && inside(n, this.modal); n = n.parent) {
      path.push(n);
      if (n === this.modal) break;
    }
    let prevented = e.defaultPrevented,
      stopped = false;
    for (const n of path) {
      if (!this.enabled) return;
      if (n.destroyed || n.retained) continue;
      const point = this.#point(n, x, y);
      if (!point) break;
      const event: UIWheelEvent = {
        x,
        y,
        localX: point.x / (point.box.w / n.box.w || 1),
        localY: point.y / (point.box.h / n.box.h || 1),
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaZ: e.deltaZ,
        deltaMode,
        phase: e.phase ?? 'none',
        momentumPhase: e.momentumPhase ?? 'none',
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
          e.preventDefault();
        },
        stopPropagation() {
          stopped = true;
          e.stopPropagation();
        },
      };
      if (!n.props.disabled) this.call(() => n.props.onWheel?.(event));
      if (stopped) break;
    }
    if (prevented || target.unmounted || !this.enabled) return;
    // A field's own text scrolls before the region around it, after custom handlers.
    if (e.nativeScroll?.()) {
      // The field can scroll without a press or focus change.
      if (!e.ctrlKey) interruptScrollPath(target);
      return;
    }
    // Ctrl + wheel is the browser's zoom (a trackpad pinch on macOS), never a scroll, as over a document.
    if (e.ctrlKey) return;
    // Over regions on both axes, an event scrolls only the axis it mostly points along. A trackpad's
    // sideways jitter would otherwise hold the content of a vertical region still.
    const crossed = path.some((n) => isScroller(n) && horizontal(n));
    const deltaX = e.deltaX || (e.shiftKey ? e.deltaY : 0);
    const sideways = crossed && (Math.abs(deltaX) > Math.abs(e.deltaY) || (e.shiftKey && !e.deltaX));
    for (const n of path) {
      if (n.unmounted || n.props.disabled || n.props.style?.overflow !== 'scroll') continue;
      const across = horizontal(n);
      if (crossed && across !== sideways) continue;
      const delta = (across ? deltaX : e.deltaY) * (deltaMode === 1 ? 32 : deltaMode === 2 ? viewportOf(n) : 1);
      if (!delta || !Number.isFinite(delta)) continue;
      const discrete =
        n.props.smoothScrollSteps &&
        !n.scrollDriver &&
        (deltaMode === 1 || deltaMode === 2 || e.notch) &&
        (!e.phase || e.phase === 'none') &&
        (!e.momentumPhase || e.momentumPhase === 'none');
      let handled: boolean;
      if (discrete) {
        const current = stepTarget(n);
        handled = scrollStep(n, current + delta, current);
      } else {
        handled = wheelScroll(n, delta, Boolean(e.elastic) && deltaMode === 0, e.timeStamp ?? 0);
        if (handled && !n.unmounted) interruptAncestorSeeks(n);
      }
      if (handled) {
        e.preventDefault();
        return;
      }
      if (n === this.modal) return;
    }
  }
}
