import { activeElementFor } from '../browser/focus-scope.ts';
import { present } from '../present.ts';
import { attribute, property } from './attributes.ts';
import type { Box, HostNode } from './nodes.ts';
import type { PickerProps } from '../platform/editor-types.ts';

interface Entry {
  eligible: boolean;
  /** Its own element, in browsers that cannot be asked to open one. */
  element?: HTMLSelectElement;
  css?: string;
}

/** Where a Select shows on the surface. */
export interface PickerPlace {
  abs: Box;
  clip: Box | undefined;
  /** The parts that something in front of it covers. */
  covering: () => Box[];
}

/** A CSS path around what is left of a box without some parts of it. */
function pathWithout({ x, y, w, h }: Box, parts: Box[]) {
  const edges = (from: number, size: number, ends: number[]) =>
    [...new Set([from, from + size, ...ends.filter((end) => end > from && end < from + size)])].sort((a, b) => a - b);
  const columns = edges(
    x,
    w,
    parts.flatMap((part) => [part.x, part.x + part.w]),
  );
  const rows = edges(
    y,
    h,
    parts.flatMap((part) => [part.y, part.y + part.h]),
  );
  let path = '';
  for (const [i, top] of rows.slice(0, -1).entries())
    for (const [j, left] of columns.slice(0, -1).entries()) {
      const [right, bottom] = [present(columns[j + 1]), present(rows[i + 1])];
      const [cx, cy] = [(left + right) / 2, (top + bottom) / 2];
      if (parts.some((part) => cx > part.x && cx < part.x + part.w && cy > part.y && cy < part.y + part.h)) continue;
      path += `M${left - x} ${top - y}H${right - x}V${bottom - y}H${left - x}Z`;
    }
  // An empty path would not clip at all in every browser.
  return `path('${path || 'M0 0Z'}')`;
}

/**
 * @internal Opens the platform's own picker for a Select that the canvas draws: a menu on a desktop, a wheel or sheet on
 * a phone. One invisible `<select>` per root, made when it is first needed, has the focus while a Select does, so the
 * platform's keys work too. Safari cannot be asked to open a picker. There, each Select has an invisible element over
 * it that takes the press itself.
 */
export class PickerManager {
  readonly #asks = 'showPicker' in HTMLSelectElement.prototype;
  readonly #entries = new Map<HostNode, Entry>();
  /** The options an element has, to fill it again only when they change. */
  readonly #filled = new WeakMap<HTMLSelectElement, PickerProps['options']>();
  readonly #events = new AbortController();
  readonly #container: HTMLElement;
  readonly #commit: (callback: () => void) => void;
  readonly #focusChanged: (node: HostNode, focused: boolean) => void;
  readonly #placeOf: (node: HostNode) => PickerPlace;
  #shared: HTMLSelectElement | undefined;
  #active: HostNode | undefined;
  #moving = false;

  constructor(
    container: HTMLElement,
    commit: (callback: () => void) => void,
    focusChanged: (node: HostNode, focused: boolean) => void,
    placeOf: (node: HostNode) => PickerPlace,
  ) {
    this.#container = container;
    this.#commit = commit;
    this.#focusChanged = focusChanged;
    this.#placeOf = placeOf;
  }

  #create(owner: () => HostNode | undefined) {
    const element = document.createElement('select');
    element.dataset.ludicPicker = '';
    // The root has one place in the page's Tab order, and moves through its own controls itself.
    element.tabIndex = -1;
    const { signal } = this.#events;
    element.addEventListener(
      'change',
      () => {
        const node = owner();
        const picker = node?.props.picker;
        if (!node || !picker || node.unmounted || node.props.disabled) return;
        const chosen = picker.options[element.selectedIndex];
        if (chosen && chosen.value !== picker.value) this.#commit(() => picker.onValueChange(chosen.value));
        // The application decides. Show its answer.
        if (!node.unmounted) this.#choose(element, node);
      },
      { signal },
    );
    element.addEventListener(
      'focus',
      () => {
        const node = owner();
        if (this.#moving || !node) return;
        this.#active = node;
        this.#focusChanged(node, true);
      },
      { signal },
    );
    element.addEventListener(
      'blur',
      () => {
        const node = this.#active;
        // A window in the background keeps its focus.
        if (this.#moving || activeElementFor(element) === element || !node) return;
        this.#active = undefined;
        this.#focusChanged(node, false);
      },
      { signal },
    );
    this.#container.append(element);
    return element;
  }
  #elementFor(node: HostNode) {
    if (this.#asks) return (this.#shared ??= this.#create(() => this.#active));
    const entry = present(this.#entries.get(node), 'picker');
    return (entry.element ??= this.#create(() => node));
  }
  #choose(element: HTMLSelectElement, node: HostNode) {
    const { options, value } = present(node.props.picker, 'picker props');
    const index = options.findIndex((option) => option.value === value);
    if (element.selectedIndex !== index) element.selectedIndex = index;
  }
  /** Gives an element its options, and lies it over the control, where the platform opens its picker. */
  #describe(node: HostNode, element: HTMLSelectElement) {
    const { options } = present(node.props.picker, 'picker props');
    if (this.#filled.get(element) !== options) {
      element.replaceChildren(
        ...options.map(({ value, label, disabled = false }) => {
          const option = new Option(label, value);
          option.disabled = disabled;
          return option;
        }),
      );
      this.#filled.set(element, options);
    }
    this.#choose(element, node);
    attribute(element, 'aria-label', node.props.label ?? '');
    property(element, 'disabled', Boolean(node.props.disabled));
    const { abs, clip, covering } = this.#placeOf(node);
    const [left, top] = [Math.max(abs.x, clip?.x ?? abs.x), Math.max(abs.y, clip?.y ?? abs.y)];
    const right = Math.min(abs.x + abs.w, clip ? clip.x + clip.w : Infinity);
    const bottom = Math.min(abs.y + abs.h, clip ? clip.y + clip.h : Infinity);
    const shown = { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
    // An element that takes presses itself leaves those to whatever lies over the control on the canvas.
    const covered = this.#asks ? [] : covering();
    // Touch browsers zoom into a control whose text is smaller than 16px.
    const css =
      `position:absolute;box-sizing:border-box;margin:0;border:0;padding:0;opacity:0;font-size:16px;cursor:inherit;` +
      `left:${left}px;top:${top}px;width:${shown.w}px;height:${shown.h}px;` +
      `pointer-events:${this.#asks ? 'none' : 'auto'};` +
      (covered.length ? `clip-path:${pathWithout(shown, covered)};` : '');
    const entry = this.#entries.get(node);
    if (!entry || (entry.css === css && element.style.cssText)) return;
    entry.css = css;
    element.style.cssText = css;
  }

  focus(node: HostNode) {
    if (!this.#entries.get(node)?.eligible || node.unmounted) return false;
    const previous = this.#active;
    const element = this.#elementFor(node);
    if (previous !== node) {
      const entry = this.#entries.get(node);
      if (entry) delete entry.css;
    }
    this.#active = node;
    this.#describe(node, element);
    this.#moving = true;
    try {
      element.focus({ preventScroll: true });
    } finally {
      this.#moving = false;
    }
    if (activeElementFor(element) === element) {
      this.#focusChanged(node, true);
      return true;
    }
    this.#active = undefined;
    if (previous) this.#focusChanged(previous, false);
    return false;
  }
  open(node: HostNode) {
    if (!this.focus(node) || this.#active !== node || !this.#asks) return;
    try {
      this.#elementFor(node).showPicker();
    } catch (error) {
      // Refused without a recent press, and inside a frame from another site. The keys still change the value.
      if (!(error instanceof DOMException)) throw error;
    }
  }
  /** Whether the browser handles a key itself. */
  takes(event: KeyboardEvent) {
    return event.target instanceof HTMLSelectElement && event.key !== 'Tab' && event.key !== 'Escape';
  }

  /** Follows what was painted. */
  sync(nodes: ReadonlyMap<HostNode, boolean>) {
    for (const node of this.#entries.keys()) if (!nodes.has(node)) this.#remove(node);
    for (const [node, eligible] of nodes) {
      const entry = this.#entries.get(node) ?? { eligible };
      this.#entries.set(node, entry);
      entry.eligible = eligible;
      if (!eligible) this.#release(node);
      if (!this.#asks) {
        const element = this.#elementFor(node);
        this.#describe(node, element);
        property(element, 'inert', !eligible);
      } else if (this.#active === node && this.#shared) this.#describe(node, this.#shared);
    }
  }
  #release(node: HostNode) {
    if (this.#active !== node) return;
    const element = this.#elementFor(node);
    this.#active = undefined;
    this.#moving = true;
    try {
      element.blur();
    } finally {
      this.#moving = false;
    }
    this.#focusChanged(node, false);
  }
  #remove(node: HostNode) {
    this.#release(node);
    this.#entries.get(node)?.element?.remove();
    this.#entries.delete(node);
  }
  destroy() {
    this.#active = undefined;
    for (const { element } of this.#entries.values()) element?.remove();
    this.#entries.clear();
    this.#events.abort();
    this.#shared?.remove();
  }
}
