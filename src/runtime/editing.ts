import { activeElementFor } from '../browser/focus-scope.ts';
import { present } from '../present.ts';
import { editorTakesScroll, interruptScrollPath } from '../scroll.ts';
import { attribute, property } from './attributes.ts';
import { FieldLayout, isRtl, paragraphAt, wordAt, type FieldShape } from './field-layout.ts';
import type { Box, HostNode } from './nodes.ts';
import type { LiveImage } from '../platform/root-types.ts';
import type { EditorProps } from '../platform/editor-types.ts';
import type { NodePlace } from '../platform/pointer.ts';
export type { EditorProps } from '../platform/editor-types.ts';

type Typing = HTMLInputElement | HTMLTextAreaElement;
type Unit = 'character' | 'word' | 'paragraph';
interface Entry {
  /** What the field shows, which can be ahead of its `value` property. */
  draft: string;
  start: number;
  end: number;
  /** The caret shows at the end of a row that goes on in the next one, not at the start of that. */
  before: boolean;
  backward: boolean;
  scroll: [x: number, y: number];
  composing: boolean;
  /** Where a composition began, to underline it. */
  composed: number;
  propValue: string;
  reported: string;
  pendingReset?: string;
  binding: EditorProps['binding'];
  eligible: boolean;
  /** Size in layout pixels, and texture pixels for each of them, when it was last painted. */
  size: [width: number, height: number];
  scale: number;
  /** The caret or text moved, so the next picture scrolls to the caret. */
  follow: boolean;
  layout?: { shape: unknown[]; lines: FieldLayout };
  picture?: { image: LiveImage; canvas: HTMLCanvasElement; shows: unknown[] };
}
interface Look {
  font: string;
  size: number;
  height: number;
  spacing: number;
  padding: number;
  color: string;
}
export interface FieldColors {
  selection: string;
}

const blinkMs = 530;
/** How often a selection moves on while the pointer is held outside the field. */
const pullMs = 50;
const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((value, i) => value === b[i]);
const measuring = () => present(document.createElement('canvas').getContext('2d'), '2D context');
// Safari gained this property late. Without it, letters are measured and drawn one at a time.
const spaces = (context: CanvasRenderingContext2D) => 'letterSpacing' in context;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The canvas draws the selection, so the browser's own highlight must not show as well. Returns what undoes it. */
function hideHighlight(element: Element) {
  const scope = element.getRootNode();
  if (!(scope instanceof Document || scope instanceof ShadowRoot) || !('adoptedStyleSheets' in scope)) return () => {};
  const sheet = new CSSStyleSheet();
  sheet.replaceSync('[data-ludic-editor]::selection{background:transparent;color:transparent}');
  scope.adoptedStyleSheets = [...scope.adoptedStyleSheets, sheet];
  return () => {
    scope.adoptedStyleSheets = scope.adoptedStyleSheets.filter((other) => other !== sheet);
  };
}

/** Where a field is, and the rectangles around it on the surface. */
export interface FieldPlace extends NodePlace {
  abs: Box;
  clip: Box | undefined;
  /** The corners of what shows of it, as fractions of its box. */
  outline: () => [x: number, y: number][];
  /** Whether another control lies over a part of it. */
  covered: () => boolean;
}

/**
 * @internal Text fields, drawn on the canvas. One invisible input and one invisible textarea, made when they are first
 * needed, receive the typing for whichever field is focused, so the platform's keyboard, input methods, clipboard and
 * undo work. Each field is a picture that is drawn again only when it looks different.
 */
export class EditorManager {
  readonly #coarse = window.matchMedia('(pointer: coarse)');
  readonly #entries = new Map<HostNode, Entry>();
  readonly #typing: { input?: HTMLInputElement; textarea?: HTMLTextAreaElement } = {};
  readonly #events = new AbortController();
  readonly #container: HTMLElement;
  readonly #commit: (callback: () => void) => void;
  readonly #focusChanged: (node: HostNode, focused: boolean) => void;
  readonly #activity: () => void;
  readonly #colors: FieldColors;
  readonly #invalidate: () => void;
  readonly #placeOf: (node: HostNode) => FieldPlace;
  #ruler: CanvasRenderingContext2D | undefined;
  /** Whose font the ruler has. */
  #ruling: FieldShape | undefined;
  #unstyle: (() => void) | undefined;
  readonly #css = new WeakMap<Typing, string>();
  /** The field that last typed into an element, whose undo history the element holds. */
  readonly #owners = new WeakMap<Typing, HostNode>();
  #active: HostNode | undefined;
  /** The page's focus is being moved here, so its events say nothing new. */
  #moving = false;
  /** Counts loaded web fonts: text measured before one arrived is measured again. */
  #fonts = 0;
  #caret = true;
  /** The last key went to the end of a row. */
  #toEnd = false;
  #blink: ReturnType<typeof setInterval> | undefined;
  #pull: ReturnType<typeof setInterval> | undefined;
  #drag: { id: number; node: HostNode; from: [number, number]; unit: Unit } | undefined;
  /** Where the input was last scrolled to, as the browser kept it. */
  #aligned: [x: number, y: number] = [0, 0];
  /** How much larger than the picture it was then. */
  #larger = 1;
  #detachedFocus = false;
  /** Keeps a canvas as a texture. The root provides it once it can. */
  images: ((canvas: HTMLCanvasElement) => LiveImage) | undefined;

  constructor(
    container: HTMLElement,
    commit: (callback: () => void) => void,
    focusChanged: (node: HostNode, focused: boolean) => void,
    activity: () => void,
    colors: FieldColors,
    invalidate: () => void,
    place: (node: HostNode) => FieldPlace,
  ) {
    this.#placeOf = place;
    this.#container = container;
    this.#commit = commit;
    this.#focusChanged = focusChanged;
    this.#activity = activity;
    this.#colors = colors;
    this.#invalidate = invalidate;
    const { signal } = this.#events;
    document.addEventListener('selectionchange', () => this.#selected(), { signal });
    const loaded = () => {
      if (!this.#entries.size) return;
      this.#fonts++;
      this.#invalidate();
    };
    document.fonts.addEventListener('loadingdone', loaded, { signal });
  }

  /** Whether an input lies over the canvas. */
  get editing() {
    return this.#active !== undefined;
  }
  isComposing(node: HostNode) {
    return this.#entries.get(node)?.composing ?? false;
  }
  value(node: HostNode) {
    return this.#entries.get(node)?.draft ?? node.props.editor?.value ?? '';
  }

  place(node: HostNode) {
    const { start, end, scroll } = this.#entries.get(node) ?? {};
    return { selection: start === undefined || end === undefined ? undefined : ([start, end] as const), scroll };
  }

  // ---- What is typed ----

  #element(node: HostNode): Typing {
    const multiline = Boolean(node.props.editor?.multiline);
    const existing = multiline ? this.#typing.textarea : this.#typing.input;
    if (existing) return existing;
    const element = document.createElement(multiline ? 'textarea' : 'input');
    if (element instanceof HTMLTextAreaElement) this.#typing.textarea = element;
    else this.#typing.input = element;
    element.dataset.ludicEditor = multiline ? 'textarea' : 'input';
    // The root has one place in the page's Tab order, and moves through its own controls itself.
    element.tabIndex = -1;
    const { signal } = this.#events;
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      handler: (node: HostNode, entry: Entry, event: HTMLElementEventMap[K]) => void,
    ) => {
      const target: HTMLElement = element;
      target.addEventListener(
        type,
        (event) => {
          const node = this.#active;
          const entry = node && this.#entries.get(node);
          if (node && entry && this.#typingFor(node) === element) handler(node, entry, event);
        },
        { signal },
      );
    };
    on('keydown', (node, _, event) => {
      this.#toEnd = event.key === 'End' || (event.metaKey && event.key === 'ArrowRight');
      if (editorTakesScroll(event)) interruptScrollPath(node);
    });
    on('pointerdown', (node) => {
      this.#toEnd = false;
      interruptScrollPath(node);
    });
    on('input', (node, entry) => {
      interruptScrollPath(node);
      this.#activity();
      this.#input(node, entry);
    });
    on('compositionstart', (node, entry) => {
      interruptScrollPath(node);
      entry.composing = true;
      entry.composed = element.selectionStart ?? 0;
    });
    on('compositionupdate', (node) => interruptScrollPath(node));
    on('compositionend', (node, entry) => {
      interruptScrollPath(node);
      this.#reconcile(node, entry);
      entry.composing = false;
      if (entry.pendingReset !== undefined) {
        this.#write(node, entry, entry.pendingReset);
        entry.reported = entry.draft;
        delete entry.pendingReset;
        this.#reconcile(node, entry);
      } else this.#input(node, entry);
    });
    on('scroll', (node, entry) => this.#scrolled(node, entry, element));
    on('select', () => this.#selected());
    // This one need not reach the document from inside a shadow root.
    on('selectionchange', () => this.#selected());
    on('keyup', () => this.#selected());
    on('blur', (node) => {
      // A window in the background keeps its focus.
      if (!this.#moving && activeElementFor(element) !== element) this.#release(node);
    });
    return element;
  }
  #typingFor(node: HostNode) {
    return node.props.editor?.multiline ? this.#typing.textarea : this.#typing.input;
  }
  /** What a browser keeps of a value: a single line has no newlines. */
  #clean(node: HostNode, value: string) {
    return node.props.editor?.multiline ? value.replace(/\r\n?/g, '\n') : value.replace(/[\r\n]/g, '');
  }
  #write(node: HostNode, entry: Entry, value: string) {
    const text = this.#clean(node, value);
    if (entry.draft !== text) {
      entry.draft = text;
      entry.start = Math.min(entry.start, text.length);
      entry.end = Math.min(entry.end, text.length);
      entry.follow = true;
    }
    const element = this.#active === node ? this.#typingFor(node) : undefined;
    // Preserve the browser's selection and undo when the property only repeats what was typed.
    if (!element || element.value === text) return;
    element.value = text;
    this.#place(element, entry);
  }
  #place(element: Typing, { start, end, backward }: Entry) {
    element.setSelectionRange(start, end, backward ? 'backward' : 'forward');
  }
  #reconcile(node: HostNode, entry: Entry) {
    const props = node.props.editor;
    if (!props || node.unmounted) return;
    if (entry.composing) {
      if (props.value !== entry.propValue && props.value !== entry.draft) entry.pendingReset = props.value;
    } else {
      this.#write(node, entry, props.value);
      entry.reported = entry.draft;
    }
    entry.propValue = props.value;
  }
  #input(node: HostNode, entry: Entry) {
    const element = this.#typingFor(node);
    if (!element || !entry.eligible || node.unmounted || node.props.disabled || node.props.editor?.readOnly) return;
    if (entry.composing) this.#reconcile(node, entry);
    const { value } = element;
    entry.draft = value;
    this.#read(element, entry);
    // An external reset during composition wins when it ends. Do not echo later drafts over it.
    if (entry.pendingReset === undefined && value !== entry.reported) {
      entry.reported = value;
      this.#commit(() => node.props.editor?.onValueChange(value));
    }
    if (node.unmounted || !this.#entries.has(node)) return;
    this.#reconcile(node, entry);
    if (!entry.composing) entry.reported = entry.draft;
    this.#show(node, entry);
  }
  #read(element: Typing, entry: Entry) {
    let [start, end] = [element.selectionStart ?? 0, element.selectionEnd ?? 0];
    const backward = element.selectionDirection === 'backward';
    if (element.type === 'password') {
      // Safari moves through both halves of a character that takes two dots. Typing between them would break it.
      const split = [start, end];
      start = this.#past(entry.draft, start, entry.start);
      end = this.#past(entry.draft, end, entry.end);
      if (start !== split[0] || end !== split[1])
        element.setSelectionRange(start, end, backward ? 'backward' : 'forward');
    }
    if (start === entry.start && end === entry.end && (backward === entry.backward || start === end)) return false;
    Object.assign(entry, { start, end, backward, before: this.#toEnd, follow: true });
    return true;
  }
  /** The edge of the character around a place, on the way there from another one. */
  #past(text: string, offset: number, from: number) {
    const inside = graphemes.segment(text).containing(offset);
    if (!inside || inside.index === offset) return offset;
    return from > offset ? inside.index : inside.index + inside.segment.length;
  }
  #selected() {
    const node = this.#active;
    const entry = node && this.#entries.get(node);
    const element = node && this.#typingFor(node);
    // Between typing and its input event the element is ahead of the draft.
    if (!entry || !element || element.value !== entry.draft || !this.#read(element, entry)) return;
    interruptScrollPath(node);
    this.#show(node, entry);
  }
  /** Draws a change that did not come from React, and restarts the caret's blinking so that it can be followed. */
  #show(node: HostNode, entry: Entry) {
    this.#beat();
    this.#draw(node, entry);
    this.#align(node, entry);
  }
  /** A touch lands on the input, so its text has to be where the picture shows it. */
  #align(node: HostNode, { scroll }: Entry) {
    const element = this.#active === node ? this.#typingFor(node) : undefined;
    if (!element) return;
    const larger = this.#enlarged(node);
    this.#larger = larger;
    element.scrollLeft = scroll[0] * larger;
    element.scrollTop = scroll[1] * larger;
    this.#aligned = [element.scrollLeft, element.scrollTop];
  }
  /** The platform scrolled the input: a finger, or a selection that reached its edge. */
  #scrolled(node: HostNode, entry: Entry, element: Typing) {
    const { scrollLeft, scrollTop } = element;
    // Setting it to where the picture is says so as well. It can have less room than the picture.
    if (scrollLeft === this.#aligned[0] && scrollTop === this.#aligned[1]) return;
    this.#aligned = [scrollLeft, scrollTop];
    interruptScrollPath(node);
    const larger = this.#enlarged(node);
    entry.scroll = this.#within(node, entry, [scrollLeft / larger, scrollTop / larger]);
    this.#draw(node, entry);
  }
  #beat() {
    clearInterval(this.#blink);
    this.#caret = true;
    if (!this.#active) return;
    this.#blink = setInterval(() => {
      this.#caret = !this.#caret;
      const node = this.#active;
      const entry = node && this.#entries.get(node);
      if (entry) this.#draw(node, entry);
    }, blinkMs);
  }

  // ---- Focus ----

  focus(node: HostNode, all = false) {
    const entry = this.#entries.get(node);
    if (!entry?.eligible || node.unmounted || node.props.disabled) return false;
    const previous = this.#active;
    if (all) Object.assign(entry, { start: 0, end: entry.draft.length, backward: false });
    const element = this.#element(node);
    if (!element.isConnected) this.#container.append(element);
    this.#unstyle ??= hideHighlight(element);
    if (previous !== node) {
      if (previous) this.#leave(previous);
      this.#active = node;
      this.#describe(node, entry, element);
      // Setting a value empties the browser's undo history, so that one field's cannot reach into another.
      if (this.#owners.get(element) !== node || element.value !== entry.draft) {
        element.value = '';
        element.value = entry.draft;
      }
      this.#owners.set(element, node);
    }
    this.#place(element, entry);
    this.#moving = true;
    try {
      element.focus({ preventScroll: true });
    } finally {
      this.#moving = false;
    }
    if (activeElementFor(element) !== element) {
      if (this.#active === node) this.#leave(node);
      if (previous && previous !== node) this.#focusChanged(previous, false);
      return false;
    }
    entry.follow = true;
    if (previous !== node) this.#focusChanged(node, true);
    if (this.#active === node) this.#show(node, entry);
    return true;
  }
  /** Stops typing into a field without deciding where the focus goes. */
  #leave(node: HostNode) {
    const entry = this.#entries.get(node);
    const element = this.#typingFor(node);
    this.#active = undefined;
    this.#drag = undefined;
    this.#beat();
    if (element) element.style.visibility = 'hidden';
    if (!entry || node.unmounted) return;
    entry.composing = false;
    delete entry.pendingReset;
    this.#reconcile(node, entry);
    this.#draw(node, entry);
  }
  #release(node: HostNode) {
    if (this.#active !== node) return;
    this.#leave(node);
    this.#focusChanged(node, false);
  }
  blur(node: HostNode) {
    if (this.#active !== node) return;
    const element = this.#typingFor(node);
    this.#release(node);
    // Told about it, the application may have moved on to another field, which types into the same element.
    if (!this.#active && element && element === activeElementFor(element)) element.blur();
  }
  /** Gives the input what the platform needs to know, and lies it over the field for input methods to find the caret. */
  #describe(node: HostNode, entry: Entry, element: Typing) {
    const props = present(node.props.editor, 'editor props');
    if (element instanceof HTMLInputElement) property(element, 'type', props.type ?? 'text');
    property(element, 'readOnly', Boolean(props.readOnly));
    property(element, 'inputMode', props.inputMode ?? 'text');
    attribute(element, 'autocomplete', props.autoComplete ?? 'off');
    property(element, 'spellcheck', props.spellCheck ?? false);
    property(element, 'dir', props.dir ?? 'auto');
    attribute(element, 'aria-label', node.props.label ?? '');
    attribute(element, 'maxlength', props.maxLength === undefined ? undefined : String(props.maxLength));
    const place = this.#placeOf(node);
    const look = this.#look(node);
    // Under another control the canvas finds out who is pressed.
    const touch = this.#coarse.matches && !place.covered();
    // On touch screens the element is see-through instead of fully transparent, and takes the finger itself. The
    // platform then adds what belongs to it: selection handles, the paste menu and the magnifier.
    const see = touch
      ? `color:transparent;-webkit-text-fill-color:transparent;caret-color:transparent;clip-path:${this.#clip(place)};`
      : 'opacity:0;';
    const factor = this.#enlarged(node);
    const { box } = place;
    const [a, b, c, d, tx, ty] = place.matrix;
    const [wide, tall] = [box.w / node.box.w || 1, box.h / node.box.h || 1];
    const [x, y] = [a * box.x + c * box.y + tx, b * box.x + d * box.y + ty];
    const matrix = [a * wide, b * wide, c * tall, d * tall].map((value) => +(value / factor).toFixed(6));
    const pad = look.padding * factor;
    // Safari cannot scroll a single line into its padding, which the picture does.
    const inset = props.multiline
      ? `border:0;padding:${pad}px;`
      : `border:solid transparent;border-width:0 ${pad}px;padding:0;`;
    const css =
      `position:absolute;box-sizing:border-box;pointer-events:${touch ? 'auto' : 'none'};appearance:none;outline:none;resize:none;` +
      `margin:0;${inset}background:transparent;box-shadow:none;${see}min-width:0;min-height:0;max-width:none;max-height:none;` +
      `left:${x}px;top:${y}px;width:${node.box.w * factor}px;height:${node.box.h * factor}px;` +
      `transform-origin:0 0;transform:matrix(${matrix.join()},0,0);font:400 ${look.size * factor}px sans-serif;` +
      `line-height:${look.height * factor}px;letter-spacing:${look.spacing * factor + this.#closer(look, factor)}px;` +
      `text-align:${props.textStyle?.textAlign ?? 'left'};text-transform:none;` +
      // A finger scrolls it, and the picture follows. A scrollbar would take room from the text.
      `overflow:${touch && props.multiline ? 'hidden auto' : 'hidden'};scrollbar-width:none;` +
      `white-space:${props.multiline ? 'pre-wrap' : 'pre'};`;
    if (this.#css.get(element) === css + look.font && !element.style.visibility) return;
    this.#css.set(element, css + look.font);
    element.style.cssText = css;
    element.style.fontFamily = look.font;
  }

  /** Touch browsers zoom into a small field that gets the focus. Its element is this much larger, and scaled back. */
  #enlarged(node: HostNode) {
    const { size } = this.#look(node);
    return size > 0 && size < 16 && this.#coarse.matches ? 16 / size : 1;
  }
  /** The part of the element that shows, after regions around the field have clipped it. */
  #clip({ abs, clip, matrix, outline }: FieldPlace) {
    if (!clip) return 'none';
    if (matrix[1] || matrix[2]) {
      const corners = outline().map((corner) => corner.map((part) => `${+(part * 100).toFixed(3)}%`).join(' '));
      return corners.length ? `polygon(${corners.join()})` : 'inset(50%)';
    }
    const inset = [clip.y - abs.y, abs.x + abs.w - clip.x - clip.w, abs.y + abs.h - clip.y - clip.h, clip.x - abs.x];
    return `inset(${inset.map((cut, i) => `${(Math.max(0, cut) / ((i % 2 ? abs.w : abs.h) || 1)) * 100}%`).join(' ')})`;
  }

  // ---- Pointer ----

  #at(node: HostNode, entry: Entry, x: number, y: number) {
    const look = this.#look(node);
    const lines = this.#lines(node, entry, look);
    const [left, top] = this.#origin(node, entry, look);
    const row = Math.max(0, (y - top) / look.height);
    const offset = lines.offset(x - left, row);
    entry.before = lines.ends(offset, Math.floor(row));
    if (node.props.editor?.type !== 'password') return offset;
    // A character can take several dots, and the caret cannot go between them.
    const inside = graphemes.segment(entry.draft).containing(offset);
    if (!inside) return offset;
    const { index, segment } = inside;
    return offset - index < segment.length / 2 ? index : index + segment.length;
  }
  #reach(text: string, offset: number, unit: Unit): [number, number] {
    return unit === 'word' ? wordAt(text, offset) : unit === 'paragraph' ? paragraphAt(text, offset) : [offset, offset];
  }
  /**
   * Places the caret under a press, in layout pixels from the field's corner. `clicks` is how many presses the system
   * counted in a row. Returns false when the field cannot be typed in.
   */
  press(node: HostNode, x: number, y: number, event: PointerEvent, clicks: number) {
    const entry = this.#entries.get(node);
    if (!entry?.eligible) return false;
    interruptScrollPath(node);
    const offset = this.#at(node, entry, x, y);
    const counted = (['character', 'word', 'paragraph'] as const)[(Math.max(1, clicks) - 1) % 3] ?? 'character';
    // Where a password's words end is part of the secret.
    const unit = counted === 'word' && node.props.editor?.type === 'password' ? 'paragraph' : counted;
    const [start, end] = this.#reach(entry.draft, offset, unit);
    if (event.shiftKey && this.#active === node) {
      const anchor = entry.backward ? entry.end : entry.start;
      this.#drag = { id: event.pointerId, node, from: [anchor, anchor], unit: 'character' };
      this.#extend(node, entry, this.#drag, offset);
    } else {
      Object.assign(entry, { start, end, backward: false });
      this.#drag = { id: event.pointerId, node, from: [start, end], unit };
    }
    const { from, id } = this.#drag;
    if (!this.focus(node)) return false;
    // Focus callbacks can move the focus on.
    this.#drag = this.#active === node && event.pointerType === 'mouse' ? { id, node, from, unit } : undefined;
    return true;
  }
  #extend(node: HostNode, entry: Entry, { from, unit }: { from: [number, number]; unit: Unit }, offset: number) {
    const [start, end] = this.#reach(entry.draft, offset, unit);
    const backward = start < from[0];
    Object.assign(entry, {
      start: Math.min(start, from[0]),
      end: Math.max(end, from[1]),
      backward,
      follow: true,
    });
    const element = this.#active === node ? this.#typingFor(node) : undefined;
    if (element) this.#place(element, entry);
  }
  /** Lets the browser open its own menu (paste, spelling) for a field: it needs an element under the pointer. */
  menu(node: HostNode) {
    if (this.#active !== node && !this.focus(node)) return;
    const element = this.#typingFor(node);
    if (!element) return;
    element.style.pointerEvents = 'auto';
    setTimeout(() => {
      this.#css.delete(element);
      this.#activity();
    }, 500);
  }
  get dragging() {
    return this.#drag?.node;
  }
  drag(x: number, y: number, event: PointerEvent) {
    const drag = this.#drag;
    const entry = drag?.id === event.pointerId ? this.#entries.get(drag.node) : undefined;
    if (!drag || !entry) return;
    const select = () => {
      const { start, end } = entry;
      this.#extend(drag.node, entry, drag, this.#at(drag.node, entry, x, y));
      if (entry.start !== start || entry.end !== end) this.#show(drag.node, entry);
    };
    select();
    clearInterval(this.#pull);
    const [at, size] = drag.node.props.editor?.multiline ? [y, entry.size[1]] : [x, entry.size[0]];
    if (at >= 0 && at <= size) return;
    // Outside the field the text goes on scrolling towards the pointer, also while that rests.
    this.#pull = setInterval(() => {
      if (this.#drag === drag) select();
      else clearInterval(this.#pull);
    }, pullMs);
  }
  /** Ends a selection by a pointer, or by any. Returns whether there was one. */
  drop(pointerId = this.#drag?.id) {
    const held = this.#drag !== undefined && this.#drag.id === pointerId;
    if (held) this.#drag = undefined;
    return held;
  }
  /** Scrolls a field's own text. Returns whether it could move. */
  /** Whether the text has more to show than fits. */
  scrolls(node: HostNode) {
    const entry = this.#entries.get(node);
    return entry
      ? this.#within(node, entry, [1e6, 1e6])
          .concat(this.#within(node, entry, [-1e6, 0]))
          .some(Boolean)
      : false;
  }
  wheel(node: HostNode, dx: number, dy: number) {
    const entry = this.#entries.get(node);
    if (!entry) return false;
    const [x, y] = entry.scroll;
    entry.scroll = this.#within(node, entry, [x + dx, y + dy]);
    if (entry.scroll[0] === x && entry.scroll[1] === y) return false;
    this.#draw(node, entry);
    this.#align(node, entry);
    return true;
  }

  // ---- Drawing ----

  #look(node: HostNode): Look {
    const style = node.props.editor?.textStyle ?? {};
    const { textScale } = node.ctx;
    const size = (style.fontSize ?? 16) * textScale;
    return {
      font: style.fontFamily ?? 'system-ui, sans-serif',
      size,
      height: size * (style.lineHeight ?? 1.4),
      spacing: (style.letterSpacing ?? 0) * textScale,
      padding: style.padding ?? 10,
      color: style.color ?? '#edf2ff',
    };
  }
  #shown(node: HostNode, entry: Entry) {
    return node.props.editor?.type === 'password' ? '•'.repeat(entry.draft.length) : entry.draft;
  }
  #lines(node: HostNode, entry: Entry, look: Look, text = this.#shown(node, entry)) {
    const { multiline = false, dir, textStyle } = node.props.editor ?? {};
    const width = Math.max(1, entry.size[0] - 2 * look.padding);
    const rtl = isRtl(text, dir);
    const shape = [width, look.font, look.size, look.spacing, multiline, rtl, textStyle?.textAlign, this.#fonts];
    const known = entry.layout && same(entry.layout.shape, shape) ? entry.layout.lines : undefined;
    if (known?.text === text) return known;
    const ruler = (this.#ruler ??= measuring());
    const each = look.spacing && !spaces(ruler) ? look.spacing : 0;
    const measured: FieldShape = {
      width,
      wrap: multiline,
      align: textStyle?.textAlign ?? 'left',
      rtl,
      measure: (part) => {
        // The fields share the ruler, and a layout goes on measuring after another field has used it.
        if (this.#ruling !== measured) this.#prepare(ruler, look, rtl);
        this.#ruling = measured;
        if (!each) return ruler.measureText(part).width;
        // As they are drawn then: one by one, without the kerning between them.
        return [...graphemes.segment(part)].reduce(
          (sum, { segment }) => sum + ruler.measureText(segment).width + each,
          0,
        );
      },
    };
    if (text.includes('\t')) {
      // As in the browser's own fields: a stop every eight spaces, and at least half a digit on.
      const every = 8 * measured.measure(' ');
      if (every > 0) measured.tab = [every, measured.measure('0') / 2];
    }
    const lines = new FieldLayout(text, measured, known);
    entry.layout = { shape, lines };
    return lines;
  }
  /** Some fonts, as Apple's own, set larger text closer. Returns what makes up for it in enlarged text. */
  #closer(look: Look, factor: number) {
    if (factor === 1) return 0;
    const ruler = (this.#ruler ??= measuring());
    this.#ruling = undefined;
    const wide = (size: number) => {
      this.#prepare(ruler, { ...look, size, spacing: 0 }, false);
      return ruler.measureText('n').width;
    };
    return +(wide(look.size) * factor - wide(look.size * factor)).toFixed(3);
  }
  #prepare(context: CanvasRenderingContext2D, look: Look, rtl: boolean) {
    context.font = `400 ${look.size}px ${look.font}`;
    context.direction = rtl ? 'rtl' : 'ltr';
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
    if (spaces(context)) context.letterSpacing = `${look.spacing}px`;
  }
  #origin(node: HostNode, entry: Entry, look: Look): [x: number, y: number] {
    const top = node.props.editor?.multiline ? look.padding : (entry.size[1] - look.height) / 2;
    return [look.padding - entry.scroll[0], top - entry.scroll[1]];
  }
  #within(node: HostNode, entry: Entry, [x, y]: [number, number]): [number, number] {
    const look = this.#look(node);
    const { lines } = this.#lines(node, entry, look);
    if (node.props.editor?.multiline) {
      const room = entry.size[1] - 2 * look.padding;
      return [0, Math.max(0, Math.min(y, lines.length * look.height - room))];
    }
    const room = entry.size[0] - 2 * look.padding;
    const line = lines[0];
    if (!line) return [0, 0];
    // Right-to-left text that is too wide reaches out of the left side.
    return [Math.max(Math.min(0, line.x), Math.min(x, Math.max(0, line.x + line.width - room))), 0];
  }
  #reveal(node: HostNode, entry: Entry, look: Look) {
    const lines = this.#lines(node, entry, look);
    const caret = entry.backward ? entry.start : entry.end;
    const row = lines.lineOf(caret, entry.before);
    const show = (at: number, size: number, from: number, room: number) =>
      at < from ? at : at + size > from + room ? at + size - room : from;
    const [x, y] = entry.scroll;
    return this.#within(node, entry, [
      show(lines.x(caret, row), 1, x, entry.size[0] - 2 * look.padding),
      show(row * look.height, look.height, y, entry.size[1] - 2 * look.padding),
    ]);
  }
  /** Called while painting. Returns the image to show over the whole box. */
  paint(node: HostNode, scale: number) {
    const existing = this.#entries.get(node);
    if (node.unmounted) return existing?.picture?.image.id;
    const entry = existing ?? this.#create(node);
    entry.size = [node.box.w, node.box.h];
    entry.scale = scale;
    this.#reconcile(node, entry);
    this.#draw(node, entry);
    return entry.picture?.image.id;
  }
  image(node: HostNode) {
    return this.#entries.get(node)?.picture?.image.id;
  }
  #draw(node: HostNode, entry: Entry) {
    const props = node.props.editor;
    const [width, height] = entry.size;
    if (!props || !this.images || !(width > 0 && height > 0 && entry.scale > 0)) return;
    const look = this.#look(node);
    const focused = this.#active === node;
    const before = entry.scroll;
    entry.scroll = entry.follow && focused ? this.#reveal(node, entry, look) : this.#within(node, entry, entry.scroll);
    entry.follow = false;
    if (focused && !same(entry.scroll, before)) this.#align(node, entry);
    const text = this.#shown(node, entry);
    const hint = text ? '' : (props.placeholder ?? '');
    const { start, end, composing, composed, scroll } = entry;
    const marked = focused && end > start;
    const caret = focused && !marked && !props.readOnly && this.#caret;
    // Lists can have many empty fields, and each picture is a texture.
    if (!entry.picture && !text && !hint && !focused) return;
    const ratio = Math.min(entry.scale, 4096 / width, 4096 / height);
    const [pixelWidth, pixelHeight] = [Math.ceil(width * ratio), Math.ceil(height * ratio)];
    const shows = [
      ...[text, hint, width, height, pixelWidth, pixelHeight, ...scroll, props.textStyle?.textAlign, props.dir],
      ...[look.font, look.size, look.height, look.spacing, look.padding, look.color, this.#fonts, props.multiline],
      ...[marked && start, marked && end, caret && end, entry.before, composing && composed, composing && end],
    ];
    if (entry.picture && same(entry.picture.shows, shows)) return;
    entry.picture ??= this.#picture(this.images);
    entry.picture.shows = shows;
    const { canvas, image } = entry.picture;
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const context = present(canvas.getContext('2d'), '2D context');
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, pixelWidth, pixelHeight);
    context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
    context.save();
    context.beginPath();
    // Room for a caret at either end.
    if (props.multiline) context.rect(0, 0, width, height);
    else context.rect(look.padding - 1, 0, width - 2 * look.padding + 2, height);
    context.clip();
    const lines = this.#lines(node, entry, look);
    const [left, top] = this.#origin(node, entry, look);
    if (marked) {
      context.fillStyle = this.#colors.selection;
      for (const [x, row, wide] of lines.range(start, end))
        context.fillRect(left + x, top + row * look.height, wide, look.height);
    }
    this.#prepare(context, look, isRtl(hint || text, props.dir));
    const metrics = context.measureText('x');
    const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = metrics;
    const baseline = top + (look.height - ascent - descent) / 2 + ascent;
    context.fillStyle = look.color;
    const write = (part: string, x: number, y: number) => {
      if (!look.spacing || spaces(context)) return context.fillText(part, x, y);
      for (const { segment } of graphemes.segment(part)) {
        context.fillText(segment, x, y);
        x += context.measureText(segment).width + look.spacing;
      }
    };
    if (hint) {
      context.globalAlpha = 0.55;
      const placed = this.#lines(node, { ...entry, scroll: [0, 0] }, look, hint);
      for (const [row, line] of placed.lines.entries())
        for (const [part, x] of placed.parts(line)) write(part, look.padding + x, baseline + row * look.height);
      context.globalAlpha = 1;
    }
    // Only the lines that show.
    const first = Math.max(0, Math.floor(-top / look.height));
    const last = Math.min(lines.lines.length, Math.ceil((height - top) / look.height));
    for (let row = first; row < last; row++) {
      const line = present(lines.lines[row], 'line');
      for (const [part, x] of lines.parts(line)) write(part, left + x, baseline + row * look.height);
    }
    if (composing)
      for (const [x, row, wide] of lines.range(Math.min(composed, end), end))
        context.fillRect(left + x, baseline + row * look.height + descent / 2, wide, 1);
    if (caret) {
      const row = lines.lineOf(end, entry.before);
      const tall = Math.min(look.height, ascent + descent);
      context.fillRect(
        Math.min(left + lines.x(end, row), width - look.padding),
        top + row * look.height + (look.height - tall) / 2,
        1,
        tall,
      );
    }
    context.restore();
    image.update();
  }
  #picture(images: (canvas: HTMLCanvasElement) => LiveImage) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    return { canvas, image: images(canvas), shows: [] };
  }

  // ---- Mounted fields ----

  #create(node: HostNode): Entry {
    const props = present(node.props.editor, 'editor props');
    const draft = this.#clean(node, props.value);
    const entry: Entry = {
      draft,
      start: draft.length,
      end: draft.length,
      before: false,
      backward: false,
      scroll: [0, 0],
      composing: false,
      composed: 0,
      propValue: props.value,
      reported: draft,
      binding: props.binding,
      eligible: false,
      size: [node.box.w, node.box.h],
      scale: 1,
      follow: false,
    };
    this.#entries.set(node, entry);
    node.releaseEditor = (destroyed) => this.remove(node, destroyed);
    return entry;
  }
  /** Follows what was painted. */
  sync(node: HostNode, eligible: boolean) {
    const entry = this.#entries.get(node) ?? this.#create(node);
    const props = present(node.props.editor, 'editor props');
    entry.eligible = eligible;
    if (entry.binding !== props.binding) entry.binding.current = null;
    entry.binding = props.binding;
    entry.binding.current ??= {
      focus: () => this.focus(node),
      blur: () => this.blur(node),
      select: () => this.focus(node, true),
    };
    if (this.#active !== node) return;
    if (!eligible) {
      this.blur(node);
      return;
    }
    this.#describe(node, entry, this.#element(node));
    // The same place in the picture is another one in the input now.
    if (this.#larger !== this.#enlarged(node)) this.#align(node, entry);
  }
  retain(live: Set<HostNode>) {
    for (const [node, entry] of this.#entries)
      if (!live.has(node)) {
        if (!node.unmounted && !node.props.editor) this.remove(node);
        else {
          entry.eligible = false;
          this.blur(node);
        }
      }
  }
  suspend() {
    for (const [node, entry] of this.#entries) {
      entry.eligible = false;
      this.blur(node);
    }
  }
  takeDetachedFocus() {
    const detached = this.#detachedFocus;
    this.#detachedFocus = false;
    return detached;
  }
  /** Ends editing. The picture stays for a field that is still animating out. */
  remove(node: HostNode, destroyed = true) {
    const entry = this.#entries.get(node);
    if (!entry) return;
    entry.eligible = false;
    entry.binding.current = null;
    if (destroyed) {
      this.#entries.delete(node);
      node.releaseEditor = undefined;
      entry.picture?.image.dispose();
    }
    const element = this.#typingFor(node);
    if (this.#active === node) {
      // Removal happens during the commit, before a dialog can inspect the page's focus. Remember it without the node.
      this.#leave(node);
      this.#detachedFocus = true;
      element?.blur();
    }
    // The element outlives the field, whose text may be a password.
    if (destroyed && element && this.#owners.get(element) === node) {
      element.value = '';
      this.#owners.delete(element);
    }
  }
  destroy() {
    for (const node of this.#entries.keys()) this.remove(node);
    clearInterval(this.#blink);
    clearInterval(this.#pull);
    this.#events.abort();
    this.#unstyle?.();
    this.#typing.input?.remove();
    this.#typing.textarea?.remove();
  }
}
