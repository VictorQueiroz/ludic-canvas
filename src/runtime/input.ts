import { present } from '../present.ts';
import { LightingPointers } from './lighting-pointers.ts';
import type { TextSelectionOptions } from '../root.ts';
// Per-root pointer capture, keyboard routing, modal focus and DOM semantics.
import { attribute } from './attributes.ts';
import { HostNode, type Box } from './nodes.ts';
import { intersect, projectLayers, type PresentedTransforms } from '../platform/layer-geometry.ts';
import type { Painter } from './paint.ts';
import {
  PointerRouter,
  inside,
  pointerTarget,
  type HostPointerEvent,
  type HostWheelEvent,
} from '../platform/pointer.ts';
import type { FieldCarrier } from '../browser/field-carrier.ts';
import { EditorManager, type EditorElement } from './editing.ts';
import type { NativeScrollManager } from '../browser/native-scroll.ts';
import { keyboardRegion, scrollByKey } from '../platform/scroll-keys.ts';
import { revealThroughScrollers } from './reveal.ts';
import { labelOf } from './semantics.ts';
import { TextSelectionManager } from '../browser/text-selection.ts';

/** Where a node shows. The node itself says so unless its layer moves without the painter. */
export type Placement = Pick<HostNode, 'abs' | 'clip'>;
type ControlElement = HTMLAnchorElement | HTMLButtonElement | EditorElement | HTMLDivElement;
function disabled(element: ControlElement) {
  return 'disabled' in element ? element.disabled : !element.hasAttribute('tabindex');
}

// An anchor must win DOM hit testing only where its canvas surface wins.
// Subtract whatever takes a press in front of it, including partial overlaps, without splitting the tab stop.
function linkClip(
  node: HostNode,
  hits: readonly HostNode[],
  placement: (node: HostNode) => Placement,
  modal?: HostNode,
) {
  const { abs: a, clip } = placement(node);
  let parts = [clip ? intersect(a, clip) : a];
  for (let i = hits.length - 1; i >= 0; i--) {
    const front = hits[i];
    if (front === node) break;
    if (!front || front.unmounted || !inside(front, modal)) continue;
    if (!pointerTarget(front) && !front.props.block && !front.props.disabled) continue;
    const shown = placement(front);
    const box = shown.clip ? intersect(shown.abs, shown.clip) : shown.abs;
    const overlap = intersect(a, box);
    if (overlap.w <= 0 || overlap.h <= 0) continue;
    parts = parts.flatMap((part): Box[] => {
      const { x, y, w, h } = intersect(part, overlap);
      if (w <= 0 || h <= 0) return [part];
      return [
        { ...part, h: y - part.y },
        { ...part, y: y + h, h: part.y + part.h - y - h },
        { x: part.x, y, w: x - part.x, h },
        { x: x + w, y, w: part.x + part.w - x - w, h },
      ].filter((r) => r.w > 0 && r.h > 0);
    });
  }
  const path = parts
    .filter((r) => r.w > 0 && r.h > 0)
    .map((r) => `M${r.x - a.x} ${r.y - a.y}h${r.w}v${r.h}h-${r.w}Z`)
    .join('');
  return `touch-action:none;clip-path:${path ? `path("${path}")` : 'inset(100%)'};`;
}

function modified(e: MouseEvent) {
  return e.ctrlKey || e.metaKey || e.shiftKey || e.altKey;
}

function syncLink(anchor: HTMLAnchorElement, node: HostNode, enabled: boolean) {
  if (!enabled && anchor === document.activeElement) anchor.blur();
  attribute(anchor, 'href', enabled ? node.props.href : undefined);
  attribute(anchor, 'tabindex', enabled ? String(node.props.tabIndex ?? 0) : undefined);
  attribute(anchor, 'aria-disabled', enabled ? undefined : 'true');
}

function syncRegionFocus(group: HTMLDivElement, node: HostNode, enabled: boolean) {
  if (!enabled && group === document.activeElement) group.blur();
  attribute(group, 'tabindex', enabled ? String(node.props.tabIndex ?? 0) : undefined);
}

type Direction = 'up' | 'down' | 'left' | 'right';
const pressable = (n: HostNode) => Boolean(n.props.role === 'link' || n.props.onPress || n.props.focusable);
const semanticGroup = (n: HostNode) =>
  n.props.style?.overflow === 'scroll' ||
  ['heading', 'tablist', 'dialog', 'region', 'listbox', 'list', 'listitem'].includes(n.props.role ?? '');

export class InputSystem extends PointerRouter {
  readonly #canvas: HTMLCanvasElement;
  readonly #a11y: HTMLElement;
  readonly #live: HTMLElement;
  readonly #events = new AbortController();
  readonly #controls = new Map<HostNode, ControlElement>();
  readonly #editors: EditorManager;
  readonly #lighting = new LightingPointers();
  override get pointerPosition() {
    return this.#lighting.position;
  }
  readonly #groups = new Map<HostNode, HTMLDivElement>();
  readonly #controlNodes = new WeakMap<HTMLElement, HostNode>();
  readonly #native?: NativeScrollManager;
  readonly #fields: (() => FieldCarrier | undefined) | undefined;
  #selectedTarget?: Element | null;
  readonly #selection: TextSelectionManager;
  get selection() {
    return this.#selection.controls;
  }
  /** Whether text fields lie over the canvas. */
  get editing() {
    return this.#editors.size > 0;
  }
  #nativePressed?: { node: HostNode; event: HostPointerEvent };
  #linkContact?: { node: HostNode; accepted: boolean };
  /** Nodes whose layers are not where the painter put them. */
  #projected: ReadonlyMap<HostNode, Placement> | undefined;
  readonly #placement = (node: HostNode): Placement => this.#projected?.get(node) ?? node;
  #announced = '';
  #pendingModalFocus = false;
  readonly #modalFocus = new Map<HostNode, HTMLElement>();

  /**
   * Trackpad scrolling past a canvas region's end stretches it and springs back (the macOS/iOS rubber band).
   * The root sets it (createUI's elasticScroll, on by default where the system rubber-bands).
   */
  elasticWheel = rubberBandPlatform();

  constructor(
    canvas: HTMLCanvasElement,
    a11y: HTMLElement,
    painter: Painter,
    commit: (callback: () => void) => void,
    nativeScrolling?: NativeScrollManager,
    selection?: boolean | TextSelectionOptions,
    presentedTransforms?: () => PresentedTransforms | undefined,
    fields?: () => FieldCarrier | undefined,
  ) {
    let capture: HTMLElement = canvas;
    let pendingAnchor: HTMLAnchorElement | undefined;
    super(painter, {
      ...(presentedTransforms ? { presentedTransforms } : {}),
      size: () => canvas.getBoundingClientRect(),
      focusSurface: () => canvas.focus({ preventScroll: true }),
      setCursor: (cursor) => {
        canvas.style.cursor = cursor;
      },
      capturePointer: (id) => {
        capture = pendingAnchor ?? canvas;
        capture.setPointerCapture(id);
      },
      hasPointerCapture: (id) => capture.hasPointerCapture(id),
      releasePointer: (id) => {
        capture.releasePointerCapture(id);
        capture = canvas;
      },
    });
    this.#canvas = canvas;
    this.#a11y = a11y;
    this.#native = nativeScrolling;
    this.#fields = fields;
    this.#selection = new TextSelectionManager(
      canvas,
      a11y,
      painter,
      (x, y, press) => this.overlayTooltip(x, y, press),
      (node, x, y) => {
        const top = this.surfaceAt(x, y);
        // An eligible track paints above its descendants even though its
        // region precedes them in the visible list.
        const track = top && this.trackAt(x, y, top);
        if (track && inside(node, track)) return false;
        for (let i = painter.visible.length - 1; i >= 0; i--) {
          const front = painter.visible[i];
          if (!front || front === node) break;
          if (!this.contains(front, x, y) || inside(front, node) || inside(node, front)) continue;
          if (front.props.pointerEvents === 'box-none') continue;
          let layer: HostNode | undefined = front;
          while (layer && layer.props.pointerEvents !== 'none') layer = layer.parent;
          if (layer) continue;
          if (
            front === top ||
            front.props.style?.background ||
            front.props.block ||
            front.props.editor ||
            front.props.onPress
          )
            return false;
          if (front.type === 'text') {
            const { abs } = this.#placement(front);
            const scale = abs.w / front.box.w || 1;
            const localX = (x - abs.x) / scale;
            const localY = (y - abs.y) / scale;
            if (
              front
                .shape(front.box.w)
                .selection.lines.some(
                  (line) =>
                    localX >= line.x &&
                    localX < line.x + line.width &&
                    localY >= line.y &&
                    localY < line.y + line.height,
                )
            )
              return false;
          }
          if (painter.imageBounds.get(front)?.some((b) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h))
            return false;
        }
        return true;
      },
      () => this.onActivity(),
      this.#lighting,
      selection,
      nativeScrolling,
      this.#placement,
    );
    this.#editors = new EditorManager(
      a11y,
      (callback) => this.call(() => commit(callback)),
      (node, focused) => {
        node.focused = focused;
        if (focused) this.#reveal(node);
        if (!node.unmounted) this.call(focused ? node.props.onFocus : node.props.onBlur);
      },
      () => this.onActivity(),
      this.#lighting,
      (event) => this.#local(event),
      !!fields,
    );
    this.#live = document.createElement('div');
    this.#live.style.cssText =
      'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap';
    this.#live.setAttribute('aria-live', 'polite');
    a11y.appendChild(this.#live);
    const options = { signal: this.#events.signal };
    const listen = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement,
      type: K,
      handler: (event: HTMLElementEventMap[K]) => void,
      passive?: boolean,
    ) => {
      target.addEventListener(
        type,
        (event) => {
          try {
            handler(event);
          } catch (error) {
            this.report(error);
          }
        },
        { ...options, ...(passive === undefined ? {} : { passive }) },
      );
    };
    const sample = (e: PointerEvent) => {
      const event = this.#pointerEvent(e);
      if (this.enabled) this.#lighting.update(canvas, e, [event.x, event.y]);
      return event;
    };
    listen(canvas, 'pointermove', (e) => {
      if (!this.#selection.pointerMove(e)) {
        this.pointerMove(sample(e));
      }
    });
    listen(canvas, 'pointerdown', (e) => {
      if (this.#selection.pointerDown(e, () => this.pointerCancel(this.#pointerEvent(e)))) this.interruptTouch(e);
      else this.pointerDown(sample(e));
    });
    listen(canvas, 'pointerup', (e) => {
      const event = sample(e);
      if (!this.#selection.pointerUp(e)) this.pointerUp(event);
      else if (e.pointerType === 'mouse') this.resumeHoverAt(event.x, event.y);
    });
    listen(canvas, 'pointercancel', (e) => {
      this.#lighting.release(canvas, e);
      this.#selection.cancelPointer(e.pointerId);
      this.pointerCancel(this.#pointerEvent(e));
    });
    // The paint sample belongs to this surface even when hover continues
    // across a native overlay. Release it independently of pointer routing.
    listen(canvas, 'pointerleave', (e) => this.#lighting.release(canvas, e));
    listen(canvas, 'lostpointercapture', (e) => {
      this.#lighting.release(canvas, e);
      this.#selection.cancelPointer(e.pointerId);
      this.pointerCancel(this.#pointerEvent(e));
    });
    // Capture on the anchor, not the canvas: the browser must target the
    // trusted click there. The router still decides whether a drag cancelled it.
    const canvasLink = (e: PointerEvent) =>
      e.target instanceof HTMLAnchorElement && !this.#native?.containsTarget(e.target);
    listen(a11y, 'pointerdown', (e) => {
      if (!canvasLink(e) || !e.isPrimary || e.button !== 0 || modified(e)) return;
      if (!(e.target instanceof HTMLAnchorElement)) return;
      const node = this.#controlNodes.get(e.target);
      if (!node) return;
      pendingAnchor = e.target;
      this.#linkContact = { node, accepted: false };
      try {
        this.pointerDown(sample(e));
      } finally {
        pendingAnchor = undefined;
      }
    });
    listen(a11y, 'pointermove', (e) => {
      if (canvasLink(e)) this.pointerMove(sample(e));
    });
    listen(a11y, 'pointerup', (e) => {
      if (canvasLink(e)) this.pointerUp(sample(e));
    });
    for (const type of ['pointercancel', 'lostpointercapture'] as const)
      listen(a11y, type, (e) => {
        if (canvasLink(e)) {
          this.#lighting.release(canvas, e);
          this.pointerCancel(this.#pointerEvent(e));
        }
      });
    const nativePointer = (event: PointerEvent, handler: 'onPointerDown' | 'onPointerUp' | 'onPointerCancel') => {
      if (handler !== 'onPointerDown') {
        const pressed = this.#nativePressed;
        if (!pressed || pressed.event.pointerId !== event.pointerId) return;
        this.#nativePressed = undefined;
        pressed.node.pressed = false;
        if (this.enabled && !pressed.node.destroyed)
          this.dispatchPointer(
            pressed.node.retained ? 'onPointerCancel' : handler,
            pressed.node,
            this.#pointerEvent(event),
          );
        return;
      }
      if (!this.enabled || !this.#native?.containsTarget(event.target) || !event.isPrimary || event.button !== 0)
        return;
      const target = event.target instanceof HTMLElement ? event.target.closest('button,a') : null;
      const node = target instanceof HTMLElement ? this.#controlNodes.get(target) : undefined;
      if (!node || node.unmounted || node.props.disabled || !inside(node, this.modal)) return;
      this.#cancelNativePointer();
      node.pressed = true;
      const input = this.#pointerEvent(event);
      this.#nativePressed = { node, event: input };
      this.dispatchPointer(handler, node, input);
    };
    const tracksHover = (target: EventTarget | null) =>
      target instanceof Element &&
      (target.hasAttribute('data-ludic-editor') ||
        // A handle can be positioned inside the scrolling content it follows.
        (this.#native?.containsTarget(target) && !target.hasAttribute('data-ludic-selection-handle')));
    const overlay = (event: PointerEvent) =>
      event.pointerType !== 'touch' && event.isPrimary && tracksHover(event.target);
    // Selection menus and drag handles don't forward hover samples. Watch
    // entry even from an editor or scroll mirror within the same container.
    listen(a11y, 'pointerover', (event) => {
      if (event.isPrimary && !tracksHover(event.target)) this.pointerLeave();
    });
    // Editors and painted content share a tooltip owner even across DOM boundaries.
    const leave = (event: PointerEvent) => {
      const next = event.relatedTarget;
      if (next === canvas || (next instanceof Node && a11y.contains(next))) return;
      this.pointerLeave();
    };
    listen(a11y, 'pointerleave', leave);
    // Native scroll viewports receive events instead of the canvas. Share text gestures
    // while preserving browser touch panning and the existing control mirrors.
    listen(a11y, 'pointerdown', (event) => {
      this.interruptTouch(event);
      // Touch on an editor or scroll mirror bypasses canvas press routing.
      // Drop the stationary hover sample without stealing another pointer's capture.
      if (event.pointerType === 'touch' && event.isPrimary) this.pointerLeave();
      else if (overlay(event)) this.overlayTooltip(...this.#local(event), true);
      if (!this.enabled) return;
      if (!this.#native?.containsTarget(event.target)) return;
      if (event.target instanceof HTMLAnchorElement) {
        if (!modified(event)) nativePointer(event, 'onPointerDown');
        return;
      }
      if (event.target instanceof Element && event.target.closest('input,textarea')) return;
      // Default control labels opt out in the selection policy. An explicit opt-in
      // takes capture on the canvas before a mirrored button can start its press.
      const target = event.target instanceof Element ? event.target.closest('button,[data-ludic-scroll]') : null;
      this.#selectedTarget = null;
      const selected = () => {
        this.#selectedTarget = target;
        this.#cancelNativePointer();
      };
      if (this.#selection.pointerDown(event, selected)) selected();
      else nativePointer(event, 'onPointerDown');
    });
    // Compatibility mouse presses after a long press must not focus the
    // native viewport or its button and collapse the canvas clipboard range.
    listen(a11y, 'mousedown', (event) => {
      if (event.target === this.#selectedTarget) event.preventDefault();
    });
    listen(a11y, 'pointermove', (event) => {
      if (overlay(event)) this.overlayTooltip(...this.#local(event));
      if (this.enabled && this.#native?.containsTarget(event.target)) this.#selection.pointerMove(event);
    });
    listen(a11y, 'pointerup', (event) => {
      if (this.#native?.containsTarget(event.target)) this.#selection.pointerUp(event);
    });
    listen(a11y, 'pointercancel', (e) => this.#selection.cancelPointer(e.pointerId));
    listen(a11y, 'pointerup', (event) => nativePointer(event, 'onPointerUp'));
    listen(a11y, 'pointercancel', (event) => nativePointer(event, 'onPointerCancel'));
    window.addEventListener('pointerup', (event) => nativePointer(event, 'onPointerUp'), options);
    window.addEventListener('pointercancel', (event) => nativePointer(event, 'onPointerCancel'), options);
    listen(canvas, 'pointerleave', leave);
    listen(canvas, 'keydown', (e) => this.#key(e));
    listen(a11y, 'keydown', (e) => this.#key(e));
    this.#takeWheel(true);
    this.#events.signal.addEventListener('abort', () => this.#takeWheel(false));
    for (const target of [canvas, a11y])
      listen(target, 'pointerover', (e) =>
        this.#takeWheel(!(this.#native?.unattended && this.#native.containsTarget(e.target))),
      );
    const loseFocus = () => {
      this.#native?.resetEdges();
      this.#lighting.clear();
      this.#cancelNativePointer();
      this.cancelPointer();
      // There may be no press to cancel, just a stationary mouse holding a track.
      this.resetHover();
    };
    window.addEventListener('blur', loseFocus, options);
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) loseFocus();
      },
      options,
    );
  }
  #cancelNativePointer() {
    const pressed = this.#nativePressed;
    this.#nativePressed = undefined;
    if (!pressed) return;
    pressed.node.pressed = false;
    if (this.enabled && !pressed.node.destroyed) this.dispatchPointer('onPointerCancel', pressed.node, pressed.event);
  }
  destroy() {
    this.#cancelNativePointer();
    this.enabled = false;
    this.#lighting.clear();
    this.#events.abort();
    this.#selection.destroy();
    this.#editors.destroy();
    this.cancelPointer();
    this.resetHover();
    this.tooltips.destroy();
    for (const button of this.#controls.values()) button.remove();
    this.#controls.clear();
    for (const group of this.#groups.values()) group.remove();
    this.#groups.clear();
    this.#modalFocus.clear();
    this.#live.remove();
  }
  setEnabled(enabled: boolean) {
    if (this.#events.signal.aborted) return;
    this.#native?.setEnabled(enabled);
    if (enabled === this.enabled) return;
    if (!enabled) this.#cancelNativePointer();
    this.#selection.setEnabled(enabled);
    this.enabled = enabled;
    if (!enabled) {
      this.#lighting.clear();
      this.cancelPointer();
      this.resetHover();
    }
    if (this.#events.signal.aborted) return;
    if (!enabled) this.#editors.suspend();
    for (const [node, button] of this.#controls) {
      const active = enabled && !node.props.disabled && inside(node, this.modal);
      if ('disabled' in button) button.disabled = !active;
      else if (button instanceof HTMLAnchorElement) syncLink(button, node, active);
      else syncRegionFocus(button, node, active);
    }
  }
  afterPaint() {
    if (
      this.#nativePressed &&
      (!this.#native?.owns(this.#nativePressed.node) ||
        this.#nativePressed.node.unmounted ||
        this.#nativePressed.node.props.disabled)
    )
      this.#cancelNativePointer();
    if (this.#events.signal.aborted) return;
    const moved = this.surface.presentedTransforms?.();
    this.#projected = moved && projectLayers(this.painter.visible, moved);
    this.#syncMirror();
    if (this.#events.signal.aborted) return;
    // Hit-test the new frame against its own modal scope, even when the mouse has not moved.
    this.refreshPointer();
    if (this.enabled) this.#selection.sync(this.enabled, this.modal);
  }
  isPointerOverUI(point: { clientX: number; clientY: number } | { x: number; y: number }): boolean {
    // Browser events also expose x/y as aliases for viewport coordinates.
    if (!('clientX' in point))
      return this.isSurfaceOccupied(point.x, point.y) || this.#selection.contains(point.x, point.y);
    const rect = this.#canvas.getBoundingClientRect();
    const x = point.clientX - rect.left,
      y = point.clientY - rect.top;
    return this.isSurfaceOccupied(x, y) || this.#selection.contains(x, y);
  }
  override hover(x: number, y: number) {
    super.hover(x, y);
    if (this.enabled) this.#selection.hover(x, y);
  }
  #pointerEvent(e: PointerEvent): HostPointerEvent {
    const [x, y] = this.#local(e);
    return {
      x,
      y,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      timeStamp: e.timeStamp,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      metaKey: e.metaKey,
      button: e.button,
      buttons: e.buttons,
      isPrimary: e.isPrimary,
      get defaultPrevented() {
        return e.defaultPrevented;
      },
      preventDefault: () => e.preventDefault(),
      stopPropagation: () => e.stopPropagation(),
    };
  }
  #wheelEvent(e: WheelEvent): HostWheelEvent {
    // Gecko can convert line deltas to pixels if a delta is read before its mode.
    const deltaMode = e.deltaMode;
    const [x, y] = this.#local(e);
    return {
      x,
      y,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      deltaZ: e.deltaZ,
      deltaMode,
      elastic: this.elasticWheel && trackpadLike(e),
      timeStamp: e.timeStamp,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      metaKey: e.metaKey,
      get defaultPrevented() {
        return e.defaultPrevented;
      },
      preventDefault: () => e.preventDefault(),
      stopPropagation: () => e.stopPropagation(),
      nativeScroll: () => {
        const editor = e.target;
        return (
          editor instanceof HTMLTextAreaElement &&
          !editor.disabled &&
          ((e.deltaY < 0 && editor.scrollTop > 0) ||
            (e.deltaY > 0 && editor.scrollTop + editor.clientHeight < editor.scrollHeight))
        );
      },
    };
  }
  announce(text: string) {
    if (text !== this.#announced) {
      this.#announced = text;
      this.#live.textContent = text;
    }
  }

  #local(e: PointerEvent | WheelEvent): [number, number] {
    const r = this.#canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }
  #focused(includeUnmounted = false): HostNode | undefined {
    return [...this.#controls].find(
      ([node, button]) => (includeUnmounted || !node.unmounted) && button === document.activeElement,
    )?.[0];
  }
  protected override focusedControl() {
    return this.#focused();
  }
  #eligible() {
    return [...this.#controls].filter(
      ([n, button]) => !disabled(button) && !n.props.disabled && !n.unmounted && inside(n, this.modal),
    );
  }
  focus(id: string): boolean {
    const match = this.#eligible().find(([n]) => n.props.id === id);
    if (!match) return false;
    match[1].focus({ preventScroll: true });
    return true;
  }
  navigate(direction: Direction): boolean {
    const candidates = this.#eligible();
    const [first] = candidates;
    if (!first) return false;
    const current = this.#focused();
    for (let node = current; node && inside(node, this.modal); node = node.parent) {
      if (node.props.onNavigate) {
        let handled = false;
        this.call(() => {
          handled = node.props.onNavigate?.(direction) ?? false;
        });
        if (handled) return true;
      }
    }
    if (!current) {
      first[1].focus({ preventScroll: true });
      return true;
    }
    const from = this.#placement(current).abs;
    const cx = from.x + from.w / 2,
      cy = from.y + from.h / 2;
    let best: ControlElement | undefined,
      score = Infinity;
    for (const [n, button] of candidates) {
      if (n === current) continue;
      const { abs } = this.#placement(n);
      const dx = abs.x + abs.w / 2 - cx,
        dy = abs.y + abs.h / 2 - cy;
      const forward = direction === 'right' ? dx : direction === 'left' ? -dx : direction === 'down' ? dy : -dy;
      const cross = direction === 'right' || direction === 'left' ? Math.abs(dy) : Math.abs(dx);
      const distance = forward + cross * 2 + (cross * cross) / Math.max(1, forward);
      if (forward > 0.5 && distance < score) {
        score = distance;
        best = button;
      }
    }
    best?.focus({ preventScroll: true });
    return Boolean(best);
  }
  protected override press(node: HostNode) {
    if (node.props.role !== 'link') return super.press(node);
    if (this.#linkContact?.node === node) this.#linkContact.accepted = true;
  }
  activateFocused(): boolean {
    const n = this.#focused();
    if (!this.enabled || !n || n.props.disabled || !inside(n, this.modal)) return false;
    if (n.props.role === 'link') {
      this.#controls.get(n)?.click();
      return true;
    }
    if (!n.props.onPress) return false;
    this.press(n);
    return true;
  }
  #key(e: KeyboardEvent) {
    if (!this.enabled) return;
    this.pressedFocus = undefined;
    this.onActivity();
    if (e.target === this.#canvas && this.#selection.key(e)) return;
    const focused = this.#focused();
    if (focused?.props.editor) {
      e.stopPropagation(); // Game bubble listeners must not consume typing or editing shortcuts.
      if (focused.props.disabled) return;
      if (e.isComposing || e.keyCode === 229 || this.#editors.isComposing(focused)) return;
      if (e.key !== 'Tab' && e.key !== 'Escape') {
        if (
          e.key === 'Enter' &&
          !e.repeat &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey &&
          !focused.props.editor.multiline &&
          focused.props.editor.onSubmit
        ) {
          e.preventDefault();
          this.call(() => focused.props.editor?.onSubmit?.(this.#editors.value(focused)));
        }
        return;
      }
    }
    let stopped = false;
    const target =
      focused ??
      (e.target === this.#canvas && e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 ? this.modal : undefined);
    for (let n = target; n && inside(n, this.modal); n = n.parent) {
      const callback = n.props.onKeyDown;
      this.call(() =>
        callback?.({
          key: e.key,
          code: e.code,
          repeat: e.repeat,
          shiftKey: e.shiftKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          preventDefault() {
            e.preventDefault();
          },
          stopPropagation() {
            stopped = true;
            e.stopPropagation();
          },
        }),
      );
      if (stopped || n === this.modal) break;
    }
    if (e.defaultPrevented || stopped) return;
    if (e.key === 'Tab' && this.modal) {
      const controls = this.#eligible()
        .map(([, button]) => button)
        .filter((button) => button.tabIndex >= 0);
      const index = controls.indexOf(document.activeElement as ControlElement);
      e.preventDefault();
      controls[(index + (e.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus({ preventScroll: true });
      return;
    }
    if (
      focused &&
      this.#controls.get(focused) === document.activeElement &&
      inside(focused, this.modal) &&
      e.keyCode !== 229 &&
      scrollByKey(focused, this.modal, e)
    )
      return;
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Enter' || e.key === ' ') {
      const current = this.#focused();
      // A region uses its labelled div, not a button with native keyboard activation.
      if (
        current &&
        current === focused &&
        keyboardRegion(current) &&
        !e.isComposing &&
        e.keyCode !== 229 &&
        this.activateFocused()
      )
        e.preventDefault();
      if (current) return;
    }
    for (let i = this.painter.hitList.length - 1; i >= 0; i--) {
      const n = this.painter.hitList[i];
      if (
        n &&
        !n.unmounted &&
        inside(n, this.modal) &&
        !n.props.disabled &&
        n.props.hotkey?.toLowerCase() === e.key.toLowerCase()
      ) {
        e.preventDefault();
        if (n.props.role === 'link') this.#controls.get(n)?.click();
        else this.press(n);
        return;
      }
    }
  }
  /** Where the on-screen keyboard starts, in the root's CSS pixels (undefined: no keyboard). */
  keyboardTop?: () => number | undefined;
  /** Reveal the focused text field (after the keyboard appears or resizes). */
  revealFocused() {
    for (const node of this.#controls.keys())
      if (node.focused && node.props.editor && !node.unmounted) this.#reveal(node);
  }
  #reveal(node: HostNode) {
    // A region's visible part ends where the keyboard starts: a field under the keyboard is scrolled above it.
    const keyboard = node.props.editor ? (this.keyboardTop?.() ?? Infinity) : Infinity;
    this.interruptFocus(node);
    revealThroughScrollers(node, keyboard);
  }
  #trackFocus(n: HostNode, element: HTMLElement) {
    if (this.#controlNodes.has(element)) return;
    if (element instanceof HTMLDivElement) {
      // Assistive technology can activate the mirror without a keydown.
      // Clicks from a nested control belong to that control alone.
      element.addEventListener('click', (event) => {
        if (event.target !== element || this.#controls.get(n) !== element || !keyboardRegion(n)) return;
        if (this.enabled && !n.unmounted && !n.props.disabled && inside(n, this.modal)) this.press(n);
      });
    }
    element.addEventListener('focus', () => {
      if (n.unmounted || !element.isConnected || this.#controls.get(n) !== element) return;
      n.focused = true;
      this.#reveal(n);
      this.call(n.props.onFocus);
    });
    element.addEventListener('blur', () => {
      if (this.#controls.get(n) !== element) return;
      n.focused = false;
      if (!n.unmounted) this.call(n.props.onBlur);
    });
    this.#controlNodes.set(element, n);
  }
  readonly #wheel = (event: WheelEvent) => {
    if (this.#events.signal.aborted || this.#native?.containsTarget(event.target)) return;
    try {
      this.wheel(this.#wheelEvent(event));
    } catch (error) {
      this.report(error);
    }
  };
  /** Browsers ask the page before they scroll anything where such a listener is, even below. So there is none while
   * the pointer is over a region that scrolls without the page. */
  #takeWheel(takes: boolean) {
    for (const element of [this.#canvas, this.#a11y])
      if (takes) element.addEventListener('wheel', this.#wheel, { passive: false });
      else element.removeEventListener('wheel', this.#wheel);
  }
  #syncMirror() {
    if (this.#native && !this.#native.unattended) this.#takeWheel(true);
    const focusedBefore = this.#focused(true);
    const lostFocus = this.#editors.takeDetachedFocus() || focusedBefore?.unmounted;
    const modal = this.currentModal();
    const previousModal = this.paintedModal;
    const changedModal = modal !== previousModal;
    const returning = Boolean(modal && this.#modalFocus.has(modal));
    const restore: HTMLElement[] = [];
    if (changedModal) {
      this.#cancelNativePointer();
      this.cancelPointer();
      if (this.#events.signal.aborted) return;
      if (modal && !returning) {
        // A replacement dialog inherits the departing scope's return target.
        // A nested dialog remembers the control that opened that inner scope.
        const previous =
          previousModal && !this.painter.visible.includes(previousModal)
            ? this.#modalFocus.get(previousModal)
            : undefined;
        const active =
          document.activeElement instanceof HTMLElement &&
          document.activeElement !== document.body &&
          document.activeElement !== document.documentElement &&
          document.activeElement !== this.#canvas
            ? document.activeElement
            : ((this.pressedFocus && this.#controls.get(this.pressedFocus)) ?? this.#canvas);
        this.#modalFocus.set(modal, previous ?? active);
      }
      this.paintedModal = modal;
    }
    for (const [scope, target] of [...this.#modalFocus].reverse()) {
      if (!this.painter.visible.includes(scope)) {
        restore.push(target);
        this.#modalFocus.delete(scope);
      }
    }
    const live = new Set<HostNode>();
    const liveEditors = new Set<HostNode>();
    const carrier = this.#fields?.();
    const liveGroups = new Set<HostNode>();
    for (const n of this.painter.hitList) {
      if (n.unmounted || !semanticGroup(n)) continue;
      liveGroups.add(n);
      let group = this.#groups.get(n);
      const native = this.#native?.host(n);
      // Detaching a focused group need not dispatch blur in every engine.
      const replacing = native ? group !== native : group?.dataset.ludicScrollHost;
      if (group && focusedBefore === n && (replacing || !keyboardRegion(n))) group.blur();
      if (native && group !== native) {
        if (group) {
          const content = present(this.#native?.content(n), 'native scroll content');
          for (const child of [...group.childNodes]) content.append(child);
          group.remove();
        }
        group = native;
        this.#groups.set(n, group);
      } else if (!native && group?.dataset.ludicScrollHost) {
        const previousGroup = group;
        group = document.createElement('div');
        const content = previousGroup.querySelector('[data-ludic-scroll-content]');
        if (content) for (const child of [...content.childNodes]) group.append(child);
        previousGroup.replaceWith(group);
        this.#groups.set(n, group);
      }
      if (!group) {
        group = document.createElement('div');
        group.style.cssText = 'position:static;pointer-events:none';
        this.#groups.set(n, group);
      }
      if (!native) group.style.cssText = 'position:static;pointer-events:none';
      attribute(group, 'role', n.props.role ?? 'region');
      attribute(group, 'aria-level', n.props.level?.toString());
      attribute(group, 'aria-label', n.props.label ?? labelOf(n));
      attribute(group, 'aria-hidden', String(Boolean(modal && !inside(n, modal) && !inside(modal, n))));
      attribute(group, 'aria-modal', n.props.role === 'dialog' ? String(n === modal) : undefined);
      attribute(
        group,
        'aria-multiselectable',
        n.props.role === 'listbox' && n.props.multiSelectable ? 'true' : undefined,
      );
      attribute(group, 'aria-posinset', n.props.positionInSet?.toString());
      attribute(group, 'aria-setsize', n.props.setSize?.toString());
      attribute(group, 'aria-orientation', n.props.orientation);
    }
    const dormant = new Set<HTMLElement>();
    const painted = new Set(this.painter.hitList);
    for (const [node, group] of this.#groups) if (!liveGroups.has(node)) dormant.add(group);
    this.#editors.collectDormant(painted, dormant);
    const previous = new Map<HTMLElement, HTMLElement>();
    const place = (node: HostNode, element: HTMLElement) => {
      let parent: HTMLElement = this.#a11y;
      for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
        const group = this.#groups.get(ancestor);
        if (group && liveGroups.has(ancestor)) {
          parent = this.#native?.content(ancestor) ?? group;
          break;
        }
      }
      const before = previous.get(parent);
      let next = before ? before.nextSibling : parent.firstChild;
      // Hidden editors and bookkeeping nodes do not change the order of live controls.
      // Moving their semantic group would reset native editing history in Chromium.
      while (
        next &&
        next !== element &&
        (next === this.#live ||
          (next instanceof HTMLElement &&
            (next.hidden ||
              dormant.has(next) ||
              next.hasAttribute('data-ludic-text-selection') ||
              next.hasAttribute('data-ludic-scroll-tile'))))
      )
        next = next.nextSibling;
      if (next !== element) parent.insertBefore(element, next);
      previous.set(parent, element);
    };
    for (const n of this.painter.hitList) {
      const group = this.#groups.get(n);
      if (group && liveGroups.has(n)) {
        place(n, group);
        // Keep one semantic region around the children, not a second focus proxy.
        if (keyboardRegion(n)) {
          const old = this.#controls.get(n);
          if (old && old !== group) old.remove();
          this.#trackFocus(n, group);
          syncRegionFocus(group, n, this.enabled && !n.props.disabled && inside(n, modal));
          this.#controls.set(n, group);
          live.add(n);
        }
      }
      if (semanticGroup(n)) continue;
      if (!pressable(n) || n.unmounted) continue;
      const label = (n.props.label ?? labelOf(n)) || n.props.href;
      if (!label) continue;
      live.add(n);
      if (n.props.editor) {
        liveEditors.add(n);
        const visible = this.enabled && inside(n, modal);
        const scrolled = this.#native?.placement(n);
        const editor = this.#editors.sync(n, visible && !n.props.disabled, visible, carrier, scrolled);
        this.#controls.set(n, editor);
        place(n, present(this.#editors.root(n), 'editor'));
        continue;
      }
      const previousControl = this.#controls.get(n);
      const link = n.props.role === 'link';
      let button = link
        ? previousControl instanceof HTMLAnchorElement
          ? previousControl
          : undefined
        : previousControl instanceof HTMLButtonElement
          ? previousControl
          : undefined;
      if (!button) {
        previousControl?.remove();
        button = link ? document.createElement('a') : document.createElement('button');
        if (button instanceof HTMLButtonElement) button.type = 'button';
        else button.draggable = false;
        button.addEventListener('click', (event) => {
          if (!(event instanceof MouseEvent)) return;
          if (
            !this.enabled ||
            n.unmounted ||
            n.props.disabled ||
            !inside(n, this.modal) ||
            this.#controls.get(n) !== event.currentTarget ||
            (event.detail && event.currentTarget === this.#selectedTarget)
          )
            return event.preventDefault();
          if (!link) return this.press(n);
          if (modified(event) || event.button !== 0) return;
          if (event.detail && !this.#native?.owns(n) && this.#linkContact?.node === n) {
            const { accepted } = this.#linkContact;
            this.#linkContact = undefined;
            if (!accepted) return event.preventDefault();
          }
          this.call(() => n.props.onPress?.(event));
        });
        this.#trackFocus(n, button);
        this.#controls.set(n, button);
        button.addEventListener('pointerenter', () => {
          if (!this.enabled || n.unmounted || !this.#native?.owns(n) || n.props.disabled) return;
          const hovered = new Set<HostNode>();
          for (let p: HostNode | undefined = n; p; p = p.parent) hovered.add(p);
          this.setHovered(hovered);
        });
        button.addEventListener('pointerleave', () => {
          if (this.#native?.owns(n)) this.setHovered(new Set());
        });
      }
      attribute(button, 'aria-label', label);
      attribute(button, 'role', n.props.role ?? 'button');
      if (!link) attribute(button, 'tabindex', String(n.props.tabIndex ?? 0));
      for (const [key, value] of Object.entries({
        checked: n.props.checked,
        expanded: n.props.expanded,
        selected: n.props.selected,
        valuemin: n.props.valueMin,
        valuemax: n.props.valueMax,
        valuenow: n.props.valueNow,
        valuetext: n.props.valueText,
        orientation: n.props.orientation,
        posinset: n.props.positionInSet,
        setsize: n.props.setSize,
      })) {
        attribute(button, `aria-${key}`, value === undefined ? undefined : String(value));
      }
      const disabled = !this.enabled || Boolean(n.props.disabled) || !inside(n, modal);
      if (button instanceof HTMLAnchorElement) syncLink(button, n, !disabled);
      else if (button.disabled !== disabled) button.disabled = disabled;
      attribute(button, 'aria-hidden', String(!inside(n, modal)));
      const { abs: a } = this.#placement(n);
      const nativePosition = this.#native?.placement(n);
      // Page button rules must not resize or transform the Yoga-owned hit/focus box.
      const style = `position:absolute;box-sizing:border-box;min-width:0;min-height:0;max-width:none;max-height:none;inset:auto;transform:none;translate:none;rotate:none;scale:none;zoom:1;animation:none;transition:none;opacity:0;user-select:none;-webkit-user-select:none;${link ? 'cursor:pointer;' : '-webkit-touch-callout:none;'}pointer-events:${link ? (disabled ? 'none' : 'auto') : nativePosition ? 'auto' : 'none'};${link && !nativePosition ? linkClip(n, this.painter.hitList, this.#placement, modal) : ''}${nativePosition ? 'touch-action:pan-y pinch-zoom;' : ''}margin:0;padding:0;border:0;left:${nativePosition?.x ?? a.x}px;top:${nativePosition?.y ?? a.y}px;width:${Math.max(0, a.w)}px;height:${Math.max(0, a.h)}px`;
      if (button.dataset.box !== style) {
        button.dataset.box = style;
        button.style.cssText = style;
      }
      place(n, button);
    }
    carrier?.placed();
    this.#editors.retain(liveEditors);
    for (const [node, button] of this.#controls)
      if (!live.has(node)) {
        if (button instanceof HTMLDivElement) syncRegionFocus(button, node, false);
        else if (!node.props.editor || node.unmounted) button.remove();
        if (this.#linkContact?.node === node) this.#linkContact = undefined;
        this.#controls.delete(node);
      }
    for (const [node, group] of this.#groups)
      if (!liveGroups.has(node)) {
        // A mounted but hidden editor keeps its DOM node (and native undo history).
        if (!node.unmounted && group.querySelector('[data-ludic-editor]')) {
          group.setAttribute('aria-hidden', 'true');
          continue;
        }
        group.remove();
        this.#groups.delete(node);
      }
    if (!changedModal && focusedBefore && !focusedBefore.unmounted) {
      const button = this.#controls.get(focusedBefore);
      if (button && !disabled(button) && button.isConnected && document.activeElement !== button)
        button.focus({ preventScroll: true });
    }
    if (changedModal) {
      // A modal can retire a native scroll host, then recreate it on close.
      // Follow its node to the current mirror; never refocus a retired control.
      const targets: HTMLElement[] = [];
      for (const previous of restore) {
        const node = this.#controlNodes.get(previous);
        if (node) {
          const current = this.#controls.get(node);
          if (current?.isConnected && !node.unmounted && !disabled(current)) targets.push(current);
        } else if (previous.isConnected && !('disabled' in previous && previous.disabled)) targets.push(previous);
      }
      if (modal) {
        const eligible = this.#eligible();
        const target = returning
          ? targets.find((element) => eligible.some(([, button]) => button === element))
          : undefined;
        const first = eligible.find(([, button]) => button.tabIndex >= 0)?.[1];
        this.#pendingModalFocus = !target && !first;
        (target ?? first ?? this.#canvas).focus({ preventScroll: true });
      } else {
        this.#pendingModalFocus = false;
        (targets[0] ?? this.#canvas).focus({ preventScroll: true });
      }
    } else if (modal && (this.#pendingModalFocus || lostFocus)) {
      const first = this.#eligible().find(([, button]) => button.tabIndex >= 0)?.[1];
      const canFocus =
        document.activeElement === this.#canvas || (lostFocus && document.activeElement === document.body);
      if (first && canFocus) {
        // Enter animations may hide all controls during the first modal frame.
        // Honor a deliberate focus move outside this root while waiting.
        first.focus({ preventScroll: true });
        this.#pendingModalFocus = false;
      } else if (!first && canFocus) {
        this.#pendingModalFocus = true;
        this.#canvas.focus({ preventScroll: true });
      }
    }
  }
}

/** Whether the system's own scroll views rubber-band (macOS, iOS, iPadOS). */
export function rubberBandPlatform() {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}

/**
 * Whether a wheel event looks like a trackpad (pixel deltas that are not a mouse wheel's notches): mouse wheels
 * report wheelDelta in multiples of 120, trackpads three times their pixel delta (Chromium, WebKit).
 */
export function trackpadLike(e: { deltaMode: number; deltaY: number; ctrlKey: boolean; wheelDeltaY?: number }) {
  if (e.deltaMode !== 0 || e.ctrlKey) return false;
  const legacy = e.wheelDeltaY;
  if (legacy === undefined || legacy === 0) return true;
  // Trackpads: |wheelDelta| = 3 × |delta|. Mouse wheels: notches of 120 with an unrelated pixel delta.
  return Math.abs(Math.abs(legacy) - Math.abs(e.deltaY) * 3) <= 1 || legacy % 120 !== 0;
}
