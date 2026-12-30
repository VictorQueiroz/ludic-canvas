// Estimate keyboard occlusion from the difference between layout and visual viewports.

export class KeyboardInset {
  #inset = 0;
  readonly #listeners = new Set<() => void>();
  readonly #events = new AbortController();
  readonly #canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.#canvas = canvas;
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => this.update();
    viewport.addEventListener('resize', update, { signal: this.#events.signal });
    viewport.addEventListener('scroll', update, { signal: this.#events.signal });
    window.addEventListener('resize', update, { signal: this.#events.signal });
    window.addEventListener('scroll', update, { signal: this.#events.signal });
    this.update();
  }

  /** CSS pixels of the canvas's bottom hidden under the keyboard. */
  get = () => this.#inset;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  update() {
    const viewport = window.visualViewport;
    let inset = 0;
    if (viewport && (viewport.scale ?? 1) === 1) {
      const rect = this.#canvas.getBoundingClientRect();
      // Client coordinates are layout-viewport relative; the visual viewport's bottom in them:
      const visibleBottom = viewport.offsetTop + viewport.height;
      // A keyboard covers at least ~100 px; smaller differences are browser chrome (toolbars) moving.
      const covered =
        Math.min(rect.bottom, window.innerHeight ?? rect.bottom) - Math.max(visibleBottom, rect.bottom - rect.height);
      inset = covered > 100 ? Math.round(Math.min(covered, rect.height)) : 0;
    }
    if (inset === this.#inset) return;
    this.#inset = inset;
    for (const listener of this.#listeners) listener();
  }

  destroy() {
    this.#events.abort();
    this.#listeners.clear();
  }
}
