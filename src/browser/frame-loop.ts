import type { FrameRequests } from '../runtime/frame-requests.ts';

/** One root in a loop. */
export interface Looped {
  frames: FrameRequests;
  /** Whether to draw now. Asked in every animation frame that runs, and it may look at the page. */
  due(): boolean;
  draw(now: number): void;
  /** Whether to ask again in the next animation frame, even without a request. */
  watching(): boolean;
}

/** Draws roots in one animation frame, which it asks the browser for only while a root needs one. */
export class FrameLoop {
  readonly #roots = new Set<Looped>();
  #raf = 0;

  /** Returns how to leave. */
  run(root: Looped) {
    this.#roots.add(root);
    const unsubscribe = root.frames.subscribe(this.#wake);
    return () => {
      unsubscribe();
      this.#roots.delete(root);
      if (this.#roots.size) return;
      cancelAnimationFrame(this.#raf);
      this.#raf = 0;
    };
  }
  readonly #wake = () => {
    this.#raf ||= requestAnimationFrame(this.#tick);
  };
  readonly #tick = (now: number) => {
    this.#raf = 0;
    // A root can stop or destroy another one while it draws.
    for (const root of [...this.#roots]) if (this.#roots.has(root) && root.due()) root.draw(now);
    if ([...this.#roots].some((root) => root.watching())) this.#wake();
  };
}
