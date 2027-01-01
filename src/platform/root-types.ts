import type { TooltipStore } from './tooltip.ts';
import type { PlatformMotion } from '../runtime/types.ts';
import type { ReactNode } from 'react';
import type { AtlasJson } from '../gfx/font.ts';
import type { FrameProfile } from '../runtime/profile.ts';
import type { SurfacePoint, ClientPoint } from './contracts.ts';

/** An MTSDF atlas and its metrics, produced by msdf-atlas-gen. Maximum: four faces per root. */
export interface FontSource {
  name: string;
  atlas: string;
  metrics: string | AtlasJson;
}

/** Visual defaults. Individual primitive styles take precedence. */
export interface UITheme {
  textColor: string;
  emphasisColor: string;
  focusRing: string;
}

/** Logical and device-pixel dimensions of the latest frame. cssWidth/cssHeight are logical units on native hosts. */
export interface FrameInfo {
  width: number;
  height: number;
  dpr: number;
  cssWidth: number;
  cssHeight: number;
  /** Backend submissions: WebGL draws in the browser, command buffers for CommandRenderer. */
  drawCalls: number;
  contextLost: boolean;
  textureBytes: number;
  /** Present only when profiling is enabled and a frame is drawn. */
  profile?: FrameProfile;
  /** Browser-native scroll presentation. RGBA estimates exclude browser/GPU overhead. */
  nativeScroll?: NativeScrollInfo;
}

export interface NativeScrollInfo {
  regions: number;
  tiles: number;
  rasterBytes: number;
  copiedTiles: number;
  copyCallMs: number;
  drawCalls: number;
  submittedQuads: number;
}

/** One scroll region on screen: how it scrolls, what it costs, and advice that would serve the user better. */
export interface ScrollDiagnostics {
  id: number;
  label?: string;
  /** "native": the browser scrolls it (momentum, iOS bounce); "canvas": the root scrolls it. */
  presentation: 'native' | 'canvas';
  /** Why a scrolling region is not native (what native scrolling needs). */
  canvasReason?: string;
  /** The node that keeps it off native scrolling (an overlapping view, a slider, an editor), when one does. */
  culprit?: string;
  viewport: { width: number; height: number };
  contentHeight: number;
  /** Content height in viewports. */
  viewports: number;
  /** Host nodes mounted inside (a VirtualList mounts only the visible rows). */
  nodes: number;
  images: number;
  /** Nodes that change their pixels every frame (pulses, tweens, flowing lines). */
  animatedNodes: number;
  tiles: number;
  rasterBytes: number;
  /** Re-rasterization over the last second: full (content changed), partial (a node changed), tiles drawn. */
  rasterPerSecond: { full: number; partial: number; tiles: number; causes: Record<string, number> };
  /** What to change, in words; empty when the region serves the user well. */
  advice: string[];
}

/** An application-drawn canvas shown by `<Image src={image.id} />`. */
export interface LiveImage {
  /** The Image `src` that shows it. */
  readonly id: string;
  /** Mark its pixels changed: the next frame uploads them in place, with no load and no blank frame. */
  update(): void;
  /** Stop showing it and free its texture. Idempotent. */
  dispose(): void;
}

/** An opaque portable focus snapshot, bound to its original root and control. */
export interface FocusTarget {
  readonly id: string | undefined;
  /** Nothing was focused or waiting for focus. */
  readonly none: boolean;
  /** Whether the control was inside the named view when captured. */
  within(id: string): boolean;
  /** Restore that control or clear focus if it no longer exists. */
  restore(): void;
}

/** Additional policies for roots using PlatformHost. */
export interface PortableFocus {
  /** Restore a focusScope, or prefer its first tabbable editor or collection item over other controls. */
  focusWithin(id: string): boolean;
  /** Cancel the matching pending focus or focusWithin request. */
  cancelFocus(id: string): void;
  focused(): FocusTarget;
  /** The control that had focus before the last primary pointer press. */
  focusedBeforePress(): FocusTarget;
}

/** A mounted React interface and its layout, input and GPU resources. */
export interface UIRoot extends Partial<PortableFocus> {
  /** Root-local capabilities. A supplied portable renderer is reported as host. They only change after creation
   * when a compositor fails twice and the page takes over. */
  readonly rendererInfo?: {
    /** `compositor` draws in a worker. The other browser backends draw on the page's thread. */
    readonly backend: 'compositor' | 'webgpu' | 'webgl2' | 'webgl1' | 'host';
    readonly features: readonly string[];
    /** Ordered reasons for skipping candidates during automatic selection, and why there is no compositor. */
    readonly skipped: readonly string[];
  };
  /** Current hovered hint and its root-local geometry. */
  readonly tooltips: TooltipStore;
  /** Deliver host reports for the negotiated scalar animation clock. */
  animatedValueEvent?(event: import('../runtime/motion/values.ts').AnimatedValueEvent): void;
  /** Return terminal events from the negotiated layer timeline clock. */
  timelineEvent?(event: import('../motion/timeline.ts').TimelineEvent): void;
  /** Return compositor reports so completed state tags can retire. */
  animationEvent?(event: import('./contracts.ts').LayerAnimationEvent): void;
  /** Browser-only controls over selectable text in the current painted tree. */
  readonly selection?: {
    text(): string;
    selectAll(): void;
    clear(): void;
    copy(): Promise<void>;
  };
  /** Estimated canvas occlusion by the visual viewport, in CSS pixels. Browser roots only. */
  keyboard?: { inset(): number; subscribe(listener: () => void): () => void };
  /** Device pixels per logical point at the current size. Reading this never resizes or draws the surface. */
  readonly deviceScale: number;
  /** Schedule an update. State, context and ordinary React hooks work inside the tree. */
  render(element: ReactNode): void;
  /** Draw a frame; now is a requestAnimationFrame timestamp in milliseconds. */
  frame(now?: number): FrameInfo;
  /**
   * Whether this root has anything new to draw, for an application that draws only when it does. Browser roots
   * only. React updates, input, scrolling, motion, images, themes and canvas size changes all ask for frames.
   */
  frames?: import('../runtime/frame-requests.ts').FrameRequests;
  /** Start or resume automatic drawing. Idempotent. */
  start(): void;
  /** Pause automatic drawing; the React tree stays mounted. */
  stop(): void;
  /** Unmount React, cancel frames, remove listeners and free resources. Idempotent. */
  destroy(): void;
  setTextScale(scale: number): void;
  /** Explicitly override the host and preset reduction flags. A zero animation scale still disables motion. */
  setReducedMotion(enabled: boolean): void;
  /** Replace this root's application motion preset. Effective on the next frame. */
  setMotion(motion: PlatformMotion): void;
  setTheme(theme: Partial<UITheme>): void;
  /** Preload image identifiers. Rejects on unknown assets or failed requests. */
  preloadImages(ids: readonly string[]): Promise<void>;
  /** Invalidate cached assets, not uploaded pixel sources. */
  invalidateImages(ids?: readonly string[]): void;
  /** Portable roots only. Upload top-down straight RGBA rows for Image. Throws without pixel support. */
  createImage?(pixels: Uint8Array, width: number, height: number): string;
  /** Retire a root-local pixel source. Unknown, released and destroyed sources are ignored. */
  releaseImage?(id: string): void;
  /**
   * Show a canvas the application draws into (charts, diagrams, animated drawings). Browser roots only. Redraw
   * the canvas, then call update(); unlike URL images it never reloads, so it cannot flash between frames.
   */
  createLiveImage?(
    source:
      HTMLCanvasElement | (typeof globalThis extends { OffscreenCanvas: { prototype: infer Canvas } } ? Canvas : never),
  ): LiveImage;
  /** Count memo cache slots by component and tree, without inspecting object properties. */
  inspectReactCaches(): readonly import('../runtime/react-cache.ts').ReactCacheCounts[];
  /** Inspect visible scroll regions and raster costs. Browser roots only. */
  scrollDiagnostics?(): ScrollDiagnostics[];
  /** Focus a named control. Portable roots wait up to three paints if missing; true means immediate focus. */
  focus(id: string): boolean;
  /** Navigate mounted geometry or an owning collection's logical items. Accepted collection focus settles in a frame. */
  navigate(direction: 'up' | 'down' | 'left' | 'right'): boolean;
  activateFocused(): boolean;
  /**
   * Whether this root reserves a point for UI, using its latest painted geometry.
   * SurfacePoint is root-local in logical units. ClientPoint accepts browser viewport coordinates;
   * portable hosts without a viewport interpret ClientPoint as root-local too. No prior movement is needed.
   * Counts controls (including disabled ones), wheel surfaces, scroll regions and block boxes.
   * Respects clipping, transforms and pointerEvents. A modal reserves the entire canvas.
   * Empty layout/decorative boxes do not count. An application world-input View does count.
   * Returns false outside the canvas, before first paint, while suspended, or after destroy.
   * Does not dispatch, cancel events, render, or report pointer capture ownership.
   */
  isPointerOverUI(point: SurfacePoint | ClientPoint): boolean;
  inspect(): unknown;
  /** Unwrapped text and UTF-16 caret positions. */
  measureText(
    text: string,
    style?: import('../runtime/text-metrics.ts').TextMeasureStyle,
  ): import('../runtime/text-metrics.ts').TextMetrics;
}

/** Portable hosts expose the upload methods even when the provider lacks pixel support. */
export type PortableUIRoot = UIRoot & PortableFocus & Required<Pick<UIRoot, 'createImage' | 'releaseImage'>>;
