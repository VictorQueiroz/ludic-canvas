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
  readonly #changed: () => void;
  readonly #far = new Set<Element>();
  readonly #placed = new WeakSet<Element>();
  readonly #styles = new Map<HTMLElement, Map<string, Css>>();
  #shown = false;
  readonly #watchers = new Map<Element, () => void>();
  readonly #range = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting === this.near(target)) continue;
        if (isIntersecting) this.#far.delete(target);
        else this.#far.add(target);
        this.#watchers.get(target)?.();
      }
      this.#changed();
    },
    { rootMargin: '100% 0px' },
  );

  constructor(changed: () => void) {
    this.#changed = changed;
  }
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
    this.#changed();
  }
  /** Moves the page without a React update. */
  scrollTo(scroll: Partial<Scroll>) {
    Object.assign(this.scroll, scroll);
    for (const listener of this.#scrolled) listener(this.scroll);
    this.#changed();
  }
  /**
   * Whether an element is within a screen of the viewport. Drawing walks every visible box, so a long
   * page leaves out what is further away. Layout still covers all of it.
   */
  near(element: Element) {
    // The observer reports later, and drawing a whole long page until then delays its first paint.
    if (!this.#placed.has(element)) {
      this.#placed.add(element);
      const { top, bottom } = element.getBoundingClientRect();
      if (bottom < -innerHeight || top > innerHeight * 2) this.#far.add(element);
    }
    return !this.#far.has(element);
  }
  watch(element: Element, listener: () => void) {
    this.#watchers.set(element, listener);
    this.#range.observe(element);
    return () => {
      this.#watchers.delete(element);
      this.#far.delete(element);
      this.#placed.delete(element);
      this.#range.unobserve(element);
    };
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
  show() {
    this.#shown = true;
    for (const [element, groups] of this.#styles) for (const css of groups.values()) set(element, css);
  }
  hide() {
    this.#shown = false;
    for (const [element, groups] of this.#styles) for (const css of groups.values()) clear(element, css);
  }
  /** A box moved or a block scrolled: draw again. */
  touch() {
    this.#changed();
  }
}
