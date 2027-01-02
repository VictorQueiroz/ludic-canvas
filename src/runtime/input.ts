import { activeElementFor } from '../browser/focus-scope.ts';
import { present } from '../present.ts';
import { LightingPointers } from './lighting-pointers.ts';
import type { TextSelectionOptions } from '../root.ts';
// Per-root pointer capture, keyboard routing and focus. The canvas holds the page's focus for every control.
import { HostNode } from './nodes.ts';
import { projectLayers, type PresentedTransforms } from '../platform/layer-geometry.ts';
import type { Painter } from './paint.ts';
import {
  PointerRouter,
  inside,
  pointerTarget,
  type HostPointerEvent,
  type HostWheelEvent,
} from '../platform/pointer.ts';
import { EditorManager } from './editing.ts';
import { PickerManager } from './pickers.ts';
import type { NativeScrollManager } from '../browser/native-scroll.ts';
import { keyboardRegion, scrollByKey } from '../platform/scroll-keys.ts';
import { revealThroughScrollers } from './reveal.ts';
import { labelOf } from './semantics.ts';
import { TextSelectionManager } from '../browser/text-selection.ts';

/** Where a node shows. The node itself says so unless its layer moves without the painter. */
export type Placement = Pick<HostNode, 'abs' | 'clip'>;
/** What a page can learn about the painted controls, for its own tests. See `listControls`. */
export interface ControlInfo {
  role: string;
  label: string;
  id: string | undefined;
  /** Relative to the canvas, in CSS pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  focused: boolean;
  disabled: boolean;
  /** Behind a dialog. */
  hidden: boolean;
  /** Undefined if it takes no focus. */
  tabIndex: number | undefined;
  href: string | undefined;
  level: number | undefined;
  checked: boolean | undefined;
  selected: boolean | undefined;
  expanded: boolean | undefined;
  valueNow: number | undefined;
  valueText: string | undefined;
  positionInSet: number | undefined;
  setSize: number | undefined;
  /** A text field's text, which can be ahead of its `value` property while it is typed. */
  value: string | undefined;
  readOnly: boolean | undefined;
  /** What is selected, from its start to its end. The caret is where both are equal. */
  selection: readonly [start: number, end: number] | undefined;
  /** How far a field's own text is scrolled. */
  scroll: readonly [x: number, y: number] | undefined;
  /** Gives it the page's focus, if it can take it. */
  focus(): void;
}

interface Modifiers {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}
const modified = (e: Modifiers) => e.ctrlKey || e.metaKey || e.shiftKey || e.altKey;

type Direction = 'up' | 'down' | 'left' | 'right';
const pressable = (n: HostNode) => Boolean(n.props.role === 'link' || n.props.onPress || n.props.focusable);
const groups = (n: HostNode) =>
  n.props.style?.overflow === 'scroll' ||
  ['heading', 'tablist', 'dialog', 'region', 'listbox', 'list', 'listitem'].includes(n.props.role ?? '');

/**
 * Dispatch a CustomEvent of this type on a root's canvas, with an array as its detail, to fill the array with its
 * `ControlInfo`. A canvas has no elements for a test to find, and this costs nothing until it is asked.
 */
export const listControls = 'ludic-controls';

export class InputSystem extends PointerRouter {
  readonly #canvas: HTMLCanvasElement;
  readonly #a11y: HTMLElement;
  readonly #events = new AbortController();
  readonly #editors: EditorManager;
  readonly #pickers: PickerManager;
  readonly #lighting = new LightingPointers();
  override get pointerPosition() {
    return this.#lighting.position;
  }
  /** The focused control. An editor also has the page's focus; for any other control the canvas has it. */
  #focused: HostNode | undefined;
  #moving = false;
  /** Which way a Tab key is taking the page's focus right now. */
  #tab = 0;
  /** Keys held when the pointer was released, which decide how a link opens. */
  #release: Modifiers | undefined;
  readonly #native?: NativeScrollManager;
  readonly #selection: TextSelectionManager;
  get selection() {
    return this.#selection.controls;
  }
  /** Whether an input receives typing at a place over the canvas. */
  get editing() {
    return this.#editors.editing;
  }
  #nativePressed?: { node: HostNode; event: HostPointerEvent };
  /** A control that a press over browser scrolling began and ended on, until the browser's click says it was no pan. */
  #nativeClick: HostNode | undefined;
  /** Nodes whose layers are not where the painter put them. */
  #projected: ReadonlyMap<HostNode, Placement> | undefined;
  readonly #placement = (node: HostNode): Placement => this.#projected?.get(node) ?? node;
  #pendingModalFocus = false;
  /** A mouse press on a text field, until its mouse event. */
  #pressing: PointerEvent | undefined;
  /** A finger or pen on a text field that has not moved. */
  #tap: { id: number; node: HostNode; x: number; y: number } | undefined;
  /** A pointer that went down on a picker's own element, which goes on to receive it. */
  #onPicker: number | undefined;
  readonly #modalFocus = new Map<HostNode, HostNode | HTMLElement>();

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
  ) {
    super(painter, {
      ...(presentedTransforms ? { presentedTransforms } : {}),
      size: () => canvas.getBoundingClientRect(),
      focusSurface: () => {
        // A tap on a field moves the focus there when it ends, without closing the on-screen keyboard in between.
        // A press on a picker's element gives that element the focus.
        if (!this.#tap && this.#onPicker === undefined) this.#focusCanvas(undefined);
      },
      setCursor: (cursor) => {
        // Regions that the browser scrolls lie over the canvas.
        canvas.style.cursor = a11y.style.cursor = cursor;
      },
      capturePointer: (id) => {
        if (id !== this.#onPicker) canvas.setPointerCapture(id);
      },
      hasPointerCapture: (id) => canvas.hasPointerCapture(id),
      releasePointer: (id) => canvas.releasePointerCapture(id),
    });
    this.#canvas = canvas;
    this.#a11y = a11y;
    this.#native = nativeScrolling;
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
        if (focused) this.#setFocus(node);
        else if (this.#focused === node) this.#setFocus(undefined);
      },
      () => this.onActivity(),
      { selection: (typeof selection === 'object' ? selection.color : undefined) ?? 'rgba(41,92,191,0.75)' },
      () => painter.visible[0]?.ctx.invalidate(),
      (node) => ({
        ...this.placeOf(node),
        abs: this.#placement(node).abs,
        clip: this.#placement(node).clip,
        outline: () => this.outlineOf(node),
        covered: () => this.covered(node, (n) => this.#placement(n).abs),
      }),
    );
    this.#pickers = new PickerManager(
      a11y,
      (callback) => this.call(() => commit(callback)),
      (node, focused) => {
        if (focused) this.#setFocus(node);
        else if (this.#focused === node) this.#setFocus(undefined);
      },
      (node) => {
        const { abs, clip } = this.#placement(node);
        const owner = this.#native?.ancestor(node);
        const content = owner && this.#native?.content(owner);
        const at = content && this.#native?.placement(node);
        return { abs, clip, reachable: () => this.reachable(node), region: at && { content, ...at } };
      },
    );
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
      if (this.#tap?.id === e.pointerId && Math.hypot(e.clientX - this.#tap.x, e.clientY - this.#tap.y) > 10)
        this.#tap = undefined;
      const field = this.#editors.dragging;
      if (field) {
        sample(e);
        const at = this.pointIn(field, ...this.#local(e));
        if (at) this.#editors.drag(...at, e);
        return;
      }
      if (!this.#selection.pointerMove(e)) {
        this.pointerMove(sample(e));
      }
    });
    listen(canvas, 'pointerdown', (e) => {
      const field = e.isPrimary ? this.#field(e) : undefined;
      this.#tap = undefined;
      if (e.isPrimary) this.#onPicker = undefined;
      if (field && e.pointerType !== 'mouse') this.#tap = { id: e.pointerId, node: field, x: e.clientX, y: e.clientY };
      else if (field) {
        // The mouse event that follows says whether this is a double click, by the system's own setting.
        this.#pressing = e;
        sample(e);
        return;
      }
      if (this.#selection.pointerDown(e, () => this.pointerCancel(this.#pointerEvent(e)))) this.interruptTouch(e);
      else this.pointerDown(sample(e));
    });
    listen(canvas, 'pointerup', (e) => {
      const event = sample(e);
      if (this.#editors.drop(e.pointerId)) return;
      this.#release = e;
      if (!this.#selection.pointerUp(e)) this.pointerUp(event);
      else if (e.pointerType === 'mouse') this.resumeHoverAt(event.x, event.y);
      const tap = this.#tap?.id === e.pointerId ? this.#tap.node : undefined;
      this.#tap = undefined;
      if (tap && this.#field(e) === tap) this.#pressField(tap, e);
    });
    // The press would move the page's focus from a field's input to the canvas.
    const mousePress = (e: MouseEvent) => {
      const field = this.#field(e);
      const press = this.#pressing;
      this.#pressing = undefined;
      if (!field) return;
      e.preventDefault();
      if (press) this.#pressField(field, press, e.detail);
    };
    listen(canvas, 'mousedown', mousePress);
    listen(canvas, 'pointercancel', (e) => {
      this.#tap = undefined;
      this.#editors.drop(e.pointerId);
      this.#lighting.release(canvas, e);
      this.#selection.cancelPointer(e.pointerId);
      this.pointerCancel(this.#pointerEvent(e));
    });
    // The paint sample belongs to this surface even when hover continues
    // across a native overlay. Release it independently of pointer routing.
    listen(canvas, 'pointerleave', (e) => this.#lighting.release(canvas, e));
    listen(canvas, 'lostpointercapture', (e) => {
      this.#editors.drop(e.pointerId);
      this.#lighting.release(canvas, e);
      this.#selection.cancelPointer(e.pointerId);
      this.pointerCancel(this.#pointerEvent(e));
    });
    // A middle click opens a link in a new tab, as on any page.
    const middle = (e: MouseEvent) => {
      const node = e.button === 1 && this.enabled ? this.hit(...this.#local(e), pointerTarget) : undefined;
      if (node?.props.role !== 'link' || (e.target !== canvas && !this.#native?.owns(node))) return;
      e.preventDefault();
      this.#follow(node, { ctrlKey: true, metaKey: true, shiftKey: e.shiftKey, altKey: false });
    };
    listen(canvas, 'auxclick', middle);
    listen(a11y, 'auxclick', middle);
    listen(canvas, 'focus', (e) => {
      if (this.#moving || !this.enabled || !this.#tab) return;
      // The page's Tab order has one stop for the whole interface. Enter it at the nearer end.
      const controls = this.#tabStops();
      this.#focusNode(controls.at(this.#tab > 0 ? 0 : -1));
      if (e.relatedTarget === null) this.#tab = 0;
    });
    listen(canvas, 'blur', () => {
      // A window in the background keeps its focus.
      if (!this.#moving && activeElementFor(this.#canvas) !== canvas) this.#setFocus(undefined);
    });
    document.addEventListener(
      'keydown',
      (e) => {
        this.#tab = e.key === 'Tab' ? (e.shiftKey ? -1 : 1) : 0;
        if (this.#tab) setTimeout(() => (this.#tab = 0));
      },
      { ...options, capture: true },
    );
    canvas.addEventListener(
      listControls,
      (event) => {
        if (event instanceof CustomEvent && Array.isArray(event.detail)) event.detail.push(...this.controls());
      },
      options,
    );
    const nativePointer = (event: PointerEvent, handler: 'onPointerDown' | 'onPointerUp' | 'onPointerCancel') => {
      if (handler !== 'onPointerDown') {
        const pressed = this.#nativePressed;
        if (!pressed || pressed.event.pointerId !== event.pointerId) return;
        this.#nativePressed = undefined;
        pressed.node.pressed = false;
        if (handler === 'onPointerUp' && this.hit(...this.#local(event), pointerTarget) === pressed.node)
          this.#nativeClick = pressed.node;
        else this.pressedFocus = undefined;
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
      const node = this.hit(...this.#local(event), pointerTarget);
      const focused = this.focusedControl();
      this.#cancelNativePointer();
      this.pressedFocus = undefined;
      this.#focusCanvas(undefined);
      if (!node) return;
      if (node === focused) this.pressedFocus = node;
      node.pressed = true;
      const input = this.#pointerEvent(event);
      this.#nativePressed = { node, event: input };
      this.dispatchPointer(handler, node, input);
    };
    // The element of a field or a picker can take the pointer. What it does to the canvas stays the same.
    const covers = (target: EventTarget | null) =>
      target instanceof Element && target.matches('[data-ludic-editor],[data-ludic-picker]');
    const picks = (target: EventTarget | null) => covers(target) && target instanceof HTMLSelectElement;
    const tracksHover = (target: EventTarget | null) =>
      target instanceof Element &&
      (covers(target) ||
        // A handle can be positioned inside the scrolling content it follows.
        (this.#native?.containsTarget(target) && !target.hasAttribute('data-ludic-selection-handle')));
    const overlay = (event: PointerEvent) =>
      event.pointerType !== 'touch' && event.isPrimary && tracksHover(event.target);
    const light = (event: PointerEvent) => {
      if (this.enabled && covers(event.target)) this.#lighting.update(a11y, event, this.#local(event));
    };
    for (const type of ['pointerover', 'pointerdown', 'pointermove', 'pointerup'] as const) listen(a11y, type, light);
    const dark = (event: PointerEvent) => {
      if (covers(event.target)) this.#lighting.release(a11y, event);
    };
    for (const type of ['pointerout', 'pointercancel', 'lostpointercapture'] as const) listen(a11y, type, dark);
    // Selection menus and drag handles don't forward hover samples. Watch
    // entry even from an editor or browser-scrolled region within the same container.
    listen(a11y, 'pointerover', (event) => {
      if (event.isPrimary && !tracksHover(event.target)) this.pointerLeave();
    });
    // Editors and painted content share a tooltip owner even across DOM boundaries.
    const leave = (event: PointerEvent) => {
      const next = event.relatedTarget;
      if (next === canvas || (next instanceof Node && a11y.contains(next))) return;
      // When the input appears under the mouse, Safari first says that the pointer went to what is around the canvas.
      const scope = canvas.getRootNode();
      const found =
        scope instanceof Document || scope instanceof ShadowRoot
          ? scope.elementFromPoint(event.clientX, event.clientY)
          : null;
      if (event.currentTarget === canvas ? a11y.contains(found) : found === canvas) return;
      this.pointerLeave();
    };
    listen(a11y, 'pointerleave', leave);
    // Native scroll viewports receive events instead of the canvas. Share text gestures
    // while preserving browser touch panning.
    listen(a11y, 'pointerdown', (event) => {
      if (picks(event.target)) {
        // The browser opens the picker. Everything else happens to the control, which can also start to scroll.
        if (event.isPrimary) this.#onPicker = event.pointerId;
        return this.pointerDown(this.#pointerEvent(event));
      }
      this.interruptTouch(event);
      // Touch on an editor or browser-scrolled region bypasses canvas press routing.
      // Drop the stationary hover sample without stealing another pointer's capture.
      if (event.pointerType === 'touch' && event.isPrimary) this.pointerLeave();
      else if (overlay(event)) this.overlayTooltip(...this.#local(event), true);
      if (!this.enabled) return;
      if (!this.#native?.containsTarget(event.target)) return;
      if (event.target instanceof Element && event.target.closest('input,textarea')) return;
      const field = event.isPrimary ? this.#field(event) : undefined;
      this.#tap = undefined;
      if (field) {
        this.#cancelNativePointer();
        if (event.pointerType === 'mouse') this.#pressing = event;
        else this.#tap = { id: event.pointerId, node: field, x: event.clientX, y: event.clientY };
        return;
      }
      // Default control labels opt out in the selection policy. An explicit opt-in
      // takes capture on the canvas before a press can start.
      const selected = () => this.#cancelNativePointer();
      if (this.#selection.pointerDown(event, selected)) selected();
      else nativePointer(event, 'onPointerDown');
    });
    // A press in a native viewport must leave the page's focus where it is.
    listen(a11y, 'mousedown', (event) => {
      if (!this.#native?.containsTarget(event.target) || picks(event.target)) return;
      event.preventDefault();
      mousePress(event);
    });
    // The browser sends no click after it has panned.
    listen(a11y, 'click', (event) => {
      const node = this.#nativeClick;
      this.#nativeClick = undefined;
      if (!this.enabled || !node || node.unmounted || node.props.disabled || !this.#native?.owns(node)) return;
      this.#release = event;
      this.press(node);
    });
    listen(a11y, 'pointermove', (event) => {
      if (event.pointerId === this.#onPicker) return this.pointerMove(this.#pointerEvent(event));
      if (overlay(event)) {
        const [x, y] = this.#local(event);
        this.overlayTooltip(x, y);
        if (picks(event.target)) super.hover(x, y);
        if (this.#native?.containsTarget(event.target)) {
          super.hover(x, y);
          // The browser does not know that a field scrolls too.
          const field = this.#native.unattended ? this.#field(event) : undefined;
          this.#takeWheel(!this.#native.unattended || Boolean(field && this.#editors.scrolls(field)));
        }
      }
      if (this.enabled && this.#native?.containsTarget(event.target)) this.#selection.pointerMove(event);
    });
    const leavePicker = (event: PointerEvent) => {
      if (event.pointerId !== this.#onPicker) return;
      try {
        if (event.type === 'pointerup') this.pointerUp(this.#pointerEvent(event));
        else this.pointerCancel(this.#pointerEvent(event));
      } catch (error) {
        this.report(error);
      }
      this.#onPicker = undefined;
    };
    for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, leavePicker, options);
    // An open menu can keep the release of the mouse to itself.
    for (const type of ['pointerdown', 'pointermove'] as const)
      window.addEventListener(
        type,
        (event) => {
          if (event.pointerType === 'mouse' && (type === 'pointerdown' || !(event.buttons & 1))) leavePicker(event);
        },
        { ...options, capture: true },
      );
    listen(a11y, 'pointerup', (event) => {
      // The browser cancels the pointer when it scrolls instead.
      const tap = this.#tap?.id === event.pointerId ? this.#tap.node : undefined;
      this.#tap = undefined;
      if (tap && this.#field(event) === tap) this.#pressField(tap, event);
      if (this.#native?.containsTarget(event.target)) this.#selection.pointerUp(event);
    });
    listen(a11y, 'pointercancel', (e) => {
      this.#tap = undefined;
      this.#selection.cancelPointer(e.pointerId);
    });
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
      this.#pressing = this.#tap = this.#onPicker = undefined;
      this.#editors.drop();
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
  #field(e: MouseEvent) {
    const node = this.enabled
      ? this.hit(...this.#local(e), (n) => pointerTarget(n) || Boolean(n.props.editor))
      : undefined;
    return node?.props.editor ? node : undefined;
  }
  #pressField(node: HostNode, e: PointerEvent, clicks = 1) {
    const [x, y] = this.#local(e);
    this.onActivity();
    this.#selection.controls.clear();
    if (e.pointerType !== 'touch') this.overlayTooltip(x, y, true);
    if (e.button === 2) return this.#editors.menu(node);
    const at = this.pointIn(node, x, y);
    if (e.button === 0 && at && this.#editors.press(node, ...at, e, clicks) && this.#editors.dragging)
      this.#canvas.setPointerCapture(e.pointerId);
  }
  /** Draws text fields, for the painter. */
  get fields() {
    return this.#editors;
  }
  #cancelNativePointer() {
    const pressed = this.#nativePressed;
    this.#nativePressed = undefined;
    this.#nativeClick = undefined;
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
    this.#pickers.destroy();
    this.cancelPointer();
    this.resetHover();
    this.tooltips.destroy();
    if (this.#focused) this.#focused.focused = false;
    this.#focused = undefined;
    this.#modalFocus.clear();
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
    if (enabled) return;
    this.#editors.suspend();
    this.#pickers.suspend();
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
    this.#syncFocus();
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
      notch: !trackpadLike(e) && !e.ctrlKey,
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
        const field = this.#field(e);
        if (!field || e.ctrlKey) return false;
        // In pixels, lines or pages.
        const [across, down] = deltaMode === 2 ? [field.box.w, field.box.h] : deltaMode ? [32, 32] : [1, 1];
        const moved = this.#editors.wheel(field, e.deltaX * across, e.deltaY * down);
        if (moved) e.preventDefault();
        return moved;
      },
    };
  }

  #local(e: MouseEvent): [number, number] {
    const r = this.#canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }
  protected override focusedControl() {
    return this.#focused;
  }
  #control(n: HostNode) {
    if (n.unmounted || !(keyboardRegion(n) || (pressable(n) && !groups(n)))) return false;
    return keyboardRegion(n) || Boolean((n.props.label ?? labelOf(n)) || n.props.href);
  }
  #eligible(n: HostNode) {
    return this.enabled && this.#control(n) && !n.props.disabled && inside(n, this.modal);
  }
  // Found when a key or a call needs them, never while drawing.
  #controls() {
    return this.painter.hitList.filter((n) => this.#eligible(n));
  }
  #tabStops() {
    return this.#controls().filter((n) => (n.props.tabIndex ?? 0) >= 0);
  }
  /** Describes the painted controls, groups and announced texts. Only the `listControls` event asks. */
  controls(): ControlInfo[] {
    const spoken = this.painter.visible.filter((n) => n.type === 'text' && n.props.announce);
    return this.painter.hitList
      .filter((n) => groups(n) || this.#control(n))
      .concat(spoken)
      .filter((n) => !n.unmounted)
      .map((n) => {
        const { abs } = this.#placement(n);
        const p = n.props;
        return {
          role: p.editor ? 'textbox' : (p.role ?? (p.announce ? 'status' : groups(n) ? 'region' : 'button')),
          label: p.announce ? n.text.replace(/\*\*/g, '') : (p.label ?? labelOf(n)),
          id: p.id,
          x: abs.x,
          y: abs.y,
          width: abs.w,
          height: abs.h,
          focused: n === this.#focused,
          disabled: !this.enabled || Boolean(p.disabled),
          hidden: Boolean(this.modal && !inside(n, this.modal) && !inside(this.modal, n)),
          tabIndex: this.#eligible(n) ? (p.tabIndex ?? 0) : undefined,
          href: p.href,
          level: p.level,
          checked: p.checked,
          selected: p.selected,
          expanded: p.expanded,
          valueNow: p.valueNow,
          valueText: p.valueText,
          positionInSet: p.positionInSet,
          setSize: p.setSize,
          value: p.editor && this.#editors.value(n),
          readOnly: p.editor && Boolean(p.editor.readOnly),
          ...this.#editors.place(n),
          focus: () => {
            if (this.#eligible(n)) this.#focusNode(n);
          },
        };
      });
  }
  #setFocus(node: HostNode | undefined) {
    const before = this.#focused;
    if (before === node) return;
    this.#focused = node;
    if (before) {
      before.focused = false;
      if (!before.unmounted) this.call(before.props.onBlur);
    }
    // The blur callback may have moved focus itself.
    if (!node || this.#focused !== node) return;
    node.focused = true;
    this.#reveal(node);
    this.call(node.props.onFocus);
  }
  /** Gives the page's focus to the canvas, for `node` or for no control. */
  #focusCanvas(node: HostNode | undefined) {
    this.#moving = true;
    try {
      this.#canvas.focus({ preventScroll: true });
    } finally {
      this.#moving = false;
    }
    this.#setFocus(node);
  }
  #focusNode(node: HostNode | undefined) {
    if (node?.props.editor) this.#editors.focus(node);
    else if (node?.props.picker) this.#pickers.focus(node);
    else this.#focusCanvas(node);
  }
  focus(id: string): boolean {
    const match = this.#controls().find((n) => n.props.id === id);
    if (!match) return false;
    this.#focusNode(match);
    return true;
  }
  navigate(direction: Direction): boolean {
    const candidates = this.#controls();
    const [first] = candidates;
    if (!first) return false;
    const current = this.#focused;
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
      this.#focusNode(first);
      return true;
    }
    const from = this.#placement(current).abs;
    const cx = from.x + from.w / 2,
      cy = from.y + from.h / 2;
    let best: HostNode | undefined,
      score = Infinity;
    for (const n of candidates) {
      if (n === current) continue;
      const { abs } = this.#placement(n);
      const dx = abs.x + abs.w / 2 - cx,
        dy = abs.y + abs.h / 2 - cy;
      const forward = direction === 'right' ? dx : direction === 'left' ? -dx : direction === 'down' ? dy : -dy;
      const cross = direction === 'right' || direction === 'left' ? Math.abs(dy) : Math.abs(dx);
      const distance = forward + cross * 2 + (cross * cross) / Math.max(1, forward);
      if (forward > 0.5 && distance < score) {
        score = distance;
        best = n;
      }
    }
    if (best) this.#focusNode(best);
    return Boolean(best);
  }
  protected override press(node: HostNode) {
    const keys = this.#release;
    this.#release = undefined;
    if (node.props.picker) this.#pickers.open(node);
    else if (node.props.role !== 'link') super.press(node);
    else this.#follow(node, keys);
  }
  /** Opens a link the way the browser opens one, including what the held keys ask for. */
  #follow(node: HostNode, keys?: Modifiers) {
    let prevented = false;
    // The browser handles a modified click. It does not replace this page.
    if (!keys || !modified(keys))
      this.call(() =>
        node.props.onPress?.({
          preventDefault() {
            prevented = true;
          },
        }),
      );
    if (prevented || !node.props.href || this.#events.signal.aborted) return;
    // In the page for as long as its click lasts, so that an application's own router can take it.
    const anchor = document.createElement('a');
    anchor.href = node.props.href;
    this.#a11y.append(anchor);
    const { ctrlKey = false, metaKey = false, shiftKey = false, altKey = false } = keys ?? {};
    anchor.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, view: window, ctrlKey, metaKey, shiftKey, altKey }),
    );
    anchor.remove();
  }
  activateFocused(): boolean {
    const n = this.#focused;
    if (!n || !this.#eligible(n) || !(n.props.onPress || n.props.role === 'link')) return false;
    this.press(n);
    return true;
  }
  #key(e: KeyboardEvent) {
    if (!this.enabled) return;
    this.pressedFocus = undefined;
    this.#release = undefined;
    this.onActivity();
    if (e.target === this.#canvas && this.#selection.key(e)) return;
    // One that a commit removed is still painted until the next frame, and takes no keys.
    const focused = this.#focused?.unmounted ? undefined : this.#focused;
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
    if (focused?.props.picker && this.#pickers.takes(e)) {
      e.stopPropagation();
      return;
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
    if (e.key === 'Tab') {
      // The focused control may not be a stop itself, but it has a place among them.
      const controls = this.#controls();
      const index = focused ? controls.indexOf(focused) : -1;
      const stop = (n: HostNode) => (n.props.tabIndex ?? 0) >= 0;
      let next = e.shiftKey
        ? controls.slice(0, Math.max(0, index)).findLast(stop)
        : controls.slice(index + 1).find(stop);
      if (this.modal) next ??= e.shiftKey ? controls.findLast(stop) : controls.find(stop);
      if (next || this.modal) {
        e.preventDefault();
        this.#focusNode(next);
      } else if (e.shiftKey && (focused?.props.editor || focused?.props.picker)) {
        // Leave from the canvas, or the browser would stop there on its way out.
        this.#focusCanvas(undefined);
      }
      return;
    }
    if (focused && inside(focused, this.modal) && e.keyCode !== 229 && scrollByKey(focused, this.modal, e)) return;
    if (e.repeat) return;
    if (focused?.props.role === 'link' && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      this.#release = e;
      if (this.activateFocused()) e.preventDefault();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (focused && (e.key === 'Enter' || e.key === ' ')) {
      if (e.isComposing || e.keyCode === 229 || (e.key === ' ' && focused.props.role === 'link')) return;
      if (this.activateFocused()) e.preventDefault();
      return;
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
        this.press(n);
        return;
      }
    }
  }
  /** Where the on-screen keyboard starts, in the root's CSS pixels (undefined: no keyboard). */
  keyboardTop?: () => number | undefined;
  /** Reveal the focused text field (after the keyboard appears or resizes). */
  revealFocused() {
    const node = this.#focused;
    if (node?.props.editor && !node.unmounted) this.#reveal(node);
  }
  #reveal(node: HostNode) {
    // A region's visible part ends where the keyboard starts: a field under the keyboard is scrolled above it.
    const keyboard = node.props.editor ? (this.keyboardTop?.() ?? Infinity) : Infinity;
    this.interruptFocus(node);
    revealThroughScrollers(node, keyboard);
  }
  readonly #wheel = (event: WheelEvent) => {
    if (this.#events.signal.aborted) return;
    try {
      const wheel = this.#wheelEvent(event);
      if (this.#native?.containsTarget(event.target)) wheel.nativeScroll?.();
      else this.wheel(wheel);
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
  /** Follows what was painted: dialogs that opened or closed, editors, and a focused control that went away. */
  #syncFocus() {
    if (this.#native && !this.#native.unattended) this.#takeWheel(true);
    const lostFocus =
      this.#editors.takeDetachedFocus() ||
      Boolean(this.#focused && (this.#focused.unmounted || !this.painter.hitList.includes(this.#focused)));
    if (lostFocus) this.#setFocus(undefined);
    const modal = this.currentModal();
    const previousModal = this.paintedModal;
    const changedModal = modal !== previousModal;
    const returning = Boolean(modal && this.#modalFocus.has(modal));
    const restore: (HostNode | HTMLElement)[] = [];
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
        const active = activeElementFor(this.#canvas);
        const outside =
          active instanceof HTMLElement && active !== document.body && active !== document.documentElement
            ? active
            : this.#canvas;
        this.#modalFocus.set(modal, previous ?? this.#focused ?? this.pressedFocus ?? outside);
      }
      this.paintedModal = modal;
    }
    for (const [scope, target] of [...this.#modalFocus].reverse()) {
      if (!this.painter.visible.includes(scope)) {
        restore.push(target);
        this.#modalFocus.delete(scope);
      }
    }
    const editors = new Set<HostNode>();
    const pickers = new Map<HostNode, boolean>();
    for (const n of this.painter.hitList) {
      if (n.props.picker && !n.unmounted) pickers.set(n, this.#eligible(n));
      if (!n.props.editor || n.unmounted || !(n.props.label ?? labelOf(n))) continue;
      editors.add(n);
      const visible = this.enabled && inside(n, modal);
      this.#editors.sync(n, visible && !n.props.disabled);
    }
    this.#editors.retain(editors);
    this.#pickers.sync(pickers);
    if (this.#focused && !changedModal && !this.#eligible(this.#focused)) this.#setFocus(undefined);
    if (changedModal) {
      const target = restore.find((n) =>
        n instanceof HostNode ? this.#eligible(n) : n.isConnected && !('disabled' in n && n.disabled),
      );
      const own = target instanceof HostNode ? target : undefined;
      if (modal) {
        const next = (returning ? own : undefined) ?? this.#tabStops()[0];
        this.#pendingModalFocus = !next;
        this.#focusNode(next);
      } else {
        this.#pendingModalFocus = false;
        if (target instanceof HTMLElement && target !== this.#canvas) target.focus({ preventScroll: true });
        else this.#focusNode(own);
      }
    } else if (modal && (this.#pendingModalFocus || lostFocus)) {
      const active = activeElementFor(this.#canvas);
      // Enter animations may hide all controls during the first modal frame.
      // Honor a deliberate focus move outside this root while waiting.
      if (active === this.#canvas || (lostFocus && active === document.body)) {
        const first = this.#tabStops()[0];
        this.#pendingModalFocus = !first;
        this.#focusNode(first);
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
