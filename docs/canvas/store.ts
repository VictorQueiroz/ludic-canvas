import type { Block } from './source.ts';

/** What the canvas page is showing. Components subscribe to the part they draw. */
export interface Page {
  header: Block | undefined;
  aside: Block | undefined;
  main: Block | undefined;
  footer: Block | undefined;
  width: number;
  height: number;
}
export interface Scroll {
  page: number;
  aside: number;
}

/** Inline styles by property name. An empty value removes the property. */
export type Css = readonly (readonly [name: string, value: string])[];
const set = (element: HTMLElement, css: Css) => {
  for (const [name, value] of css) element.style.setProperty(name, value);
};
const clear = (element: HTMLElement, css: Css) => {
  for (const [name] of css) element.style.removeProperty(name);
};

export class DocsStore {
  page: Page | undefined;
  readonly scroll: Scroll = { page: 0, aside: 0 };
  hovered: Element | undefined;
  readonly #listeners = new Set<() => void>();
  readonly #scrolled = new Set<(scroll: Scroll) => void>();
  readonly #styles = new Map<HTMLElement, Map<string, Css>>();
  #shown = false;

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  onScroll(listener: (scroll: Scroll) => void) {
    this.#scrolled.add(listener);
    listener(this.scroll);
    return () => {
      this.#scrolled.delete(listener);
    };
  }
  notify() {
    for (const listener of this.#listeners) listener();
  }
  /** Moves the page without a React update. */
  scrollTo(scroll: Partial<Scroll>) {
    Object.assign(this.scroll, scroll);
    for (const listener of this.#scrolled) listener(this.scroll);
  }
  /**
   * Styles an element to match its painted box while the canvas is the visible page. Before that, in print
   * and without a context the page keeps its own layout, which these styles would disturb.
   */
  style(element: HTMLElement, group: string, css: Css) {
    const groups = this.#styles.get(element) ?? new Map<string, Css>();
    this.#styles.set(element, groups.set(group, css));
    if (this.#shown) set(element, css);
  }
  unstyle(element: HTMLElement, group: string) {
    const groups = this.#styles.get(element);
    clear(element, groups?.get(group) ?? []);
    groups?.delete(group);
    if (groups?.size === 0) this.#styles.delete(element);
  }
  /** Lays an element under a painted box of this kind, out of the page's own layout. */
  place(element: HTMLElement, kind: string) {
    element.dataset.box = kind;
  }
  release(element: HTMLElement) {
    delete element.dataset.box;
    this.unstyle(element, 'box');
  }
  show() {
    this.#shown = true;
    for (const [element, groups] of this.#styles) for (const css of groups.values()) set(element, css);
  }
  hide() {
    this.#shown = false;
    for (const [element, groups] of this.#styles) for (const css of groups.values()) clear(element, css);
  }
}
