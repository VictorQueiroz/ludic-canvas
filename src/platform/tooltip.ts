// The box whose `tooltip` the pointer is over, as a browser finds the `title` to show. The root
// reports it; the application decides when to show it and how it looks.

/** A hovered box's tooltip and where the box is, in root-local logical units. */
export interface HoveredTooltip {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A store for `useSyncExternalStore`. */
export interface TooltipStore {
  getSnapshot(): HoveredTooltip | undefined;
  subscribe(listener: () => void): () => void;
}

export class TooltipTracker implements TooltipStore {
  #current: HoveredTooltip | undefined;
  #report?: (error: unknown) => void;
  constructor(report: (error: unknown) => void = console.error) {
    this.#report = report;
  }
  destroy() {
    this.#listeners.clear();
    this.#report = undefined;
  }
  readonly #listeners = new Set<() => void>();
  readonly getSnapshot = () => this.#current;
  readonly subscribe = (listener: () => void) => {
    if (this.#report) this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  set(next: HoveredTooltip | undefined) {
    const current = this.#current;
    if (
      current === next ||
      (current &&
        next &&
        current.text === next.text &&
        current.x === next.x &&
        current.y === next.y &&
        current.width === next.width &&
        current.height === next.height)
    )
      return;
    const snapshot = next && Object.freeze({ ...next });
    this.#current = snapshot;
    const report = this.#report;
    for (const listener of [...this.#listeners]) {
      // Teardown or a nested update may already have notified everyone.
      if (this.#current !== snapshot) break;
      try {
        listener();
      } catch (error) {
        try {
          report?.(error);
        } catch (reportError) {
          console.error(reportError);
        }
      }
    }
  }
}

/** For input drivers that report no pointer. */
export const noTooltips: TooltipStore = {
  getSnapshot: () => undefined,
  subscribe: () => () => {},
};
