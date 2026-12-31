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

export class DocsStore {
  page: Page | undefined;
  readonly scroll: Scroll = { page: 0, aside: 0 };
  hovered: Element | undefined;
  readonly #listeners = new Set<() => void>();
  readonly #scrolled = new Set<(scroll: Scroll) => void>();
  readonly #changed: () => void;
  readonly #far = new Set<Element>();
  readonly #held = new Map<HTMLElement, Map<string, () => void>>();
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
    return !this.#far.has(element);
  }
  watch(element: Element, listener: () => void) {
    this.#watchers.set(element, listener);
    this.#range.observe(element);
    return () => {
      this.#watchers.delete(element);
      this.#far.delete(element);
      this.#range.unobserve(element);
    };
  }
  /**
   * Styles an element to match its painted box. Until the canvas is shown the page keeps its own layout,
   * which these styles would disturb, so they wait for `show`.
   */
  style(element: HTMLElement, group: string, apply: () => void) {
    if (this.#shown) {
      apply();
      return;
    }
    const groups = this.#held.get(element) ?? new Map<string, () => void>();
    this.#held.set(element, groups.set(group, apply));
  }
  unstyle(element: HTMLElement, group: string, names: readonly string[]) {
    this.#held.get(element)?.delete(group);
    for (const name of names) element.style.removeProperty(name);
  }
  show() {
    this.#shown = true;
    for (const groups of this.#held.values()) for (const apply of groups.values()) apply();
    this.#held.clear();
  }
  hide() {
    this.#shown = false;
  }
  /** A box moved or a block scrolled: draw again. */
  touch() {
    this.#changed();
  }
}
