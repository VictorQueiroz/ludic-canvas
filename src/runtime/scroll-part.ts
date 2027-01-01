import type { ScrollDriver, ScrollSnapshot } from '../scroll.ts';

export class ScrollPart {
  // Cumulative viewport-anchor correction, separate from user scrolling.
  // Belongs to this viewport, not to its replaceable scroll controller.
  flowShift?: number;
  anchorShift?: number;
  scrollInitialized = false;
  hiddenScrollOffset?: number;
  /** The offset along the region's axis, like the other scroll measures here (scroll-axis.ts). */
  scrollY = 0;
  paintedScrollY = 0;
  /** The destination is reserved before the host supplies its start time. */
  scrollSeek?: import('../platform/scroll-steps.ts').ScrollSeek | undefined;
  /**
   * Elastic overscroll of a canvas-scrolled region (macOS/iOS rubber band): how far the content shows past its
   * start (negative) or far (positive) end, in layout pixels. Visual only; scrollY stays in range.
   */
  overscrollY = 0;
  /** The rubber band's input state (scroll.ts). */
  elastic?: import('../scroll.ts').ElasticState;
  scrollDriver?: ScrollDriver;
  scrollRenderRange?: { start: number; end: number };
  scrollPublishedRange?: { start: number; end: number };
  contentHeight = 0;
  scrollExtentVersion?: number;
  scrollSnapshot?: ScrollSnapshot;
  scrollEventQueued = false;
  /** The layer that the region's content was painted in while the host scrolls it. */
  scrollLayer?: import('./presence/origin.ts').PaintedLayer | undefined;
  thumb?: import('./scroll-thumb.ts').ScrollThumb;
}

const defaults = new ScrollPart();

// Install once on the prototype so layout snapshots and ordinary assignments use the same defaults.
export function installScrollAccessors(prototype: { scrollPart?: ScrollPart }) {
  function install<K extends keyof ScrollPart>(key: K) {
    Object.defineProperty(prototype, key, {
      configurable: true,
      get(this: { scrollPart?: ScrollPart }) {
        return (this.scrollPart ?? defaults)[key];
      },
      set(this: { scrollPart?: ScrollPart }, value: ScrollPart[K]) {
        if (!this.scrollPart && value === defaults[key]) return;
        (this.scrollPart ??= new ScrollPart())[key] = value;
      },
    });
  }
  for (const key of Object.keys(defaults) as (keyof ScrollPart)[]) install(key);
}
