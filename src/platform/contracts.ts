import type { ShapedRun, TextStyle } from '../gfx/font.ts';
export interface NativeTextRun {
  /** Positive 24-bit run ID. Do not recycle it while a frame may still reference it. */
  id: number;
  width: number;
  height: number;
  /** Visual fragments in draw order. A span of -1 uses the paragraph style. */
  runs?: ShapedRun[];
}

export interface NativeTextProvider {
  shape(text: string, style: TextStyle, width: number, weight: number, selection: boolean): NativeTextRun;
  /** Shape the full string once, including style.spans. Fragments share the returned handle. */
  shapeSpans?(...args: Parameters<NativeTextProvider['shape']>): NativeTextRun & { runs: ShapedRun[] };
  release(id: number): void;
  range(id: number, start: number, end: number): readonly (readonly [number, number, number, number])[];
  /** The x of the caret before each UTF-16 unit of a run shaped for a selection, and after the last. */
  carets(id: number): number[];
}

import type { AnimationSpec, MotionValue } from '../motion/spec.ts';
import type { Font, FontBook } from '../gfx/font.ts';
import type { TimelineCommand } from '../motion/timeline.ts';
import type { AnimatedValueBinding, AnimatedValueCommand } from '../runtime/motion/values.ts';
import type { Painter } from '../runtime/paint.ts';
import type { Treatments } from '../runtime/treatments.ts';
import type { ScrollPresentation } from '../runtime/presentation.ts';

/** Renderer-owned resource. Its opaque handle never crosses into the UI model. */
export interface TextureResource {
  readonly handle: unknown;
  /** Host-rasterized coverage texture, tinted by the image command. */
  readonly mask?: boolean;
  readonly width: number;
  readonly height: number;
  /** Optional positive source dimensions for fitting. Supply both, independent of raster/cache size. */
  readonly logicalWidth?: number;
  readonly logicalHeight?: number;
  readonly bytes: number;
}

export type Rgba = readonly [number, number, number, number];
export type MeasureFn = (width: number, widthMode: number, height: number, heightMode: number) => [number, number];

/** Each root owns an independent layout context; numeric handles are not native pointers. */
export interface LayoutBackend {
  /** Opt in when only tree, style, text or viewport changes can invalidate calculated boxes. */
  readonly canReuseLayout?: boolean;
  dispose(): void;
  setPointScale(scale: number): void;
  create(): number;
  free(node: number): void;
  insert(parent: number, child: number, index: number): void;
  remove(parent: number, child: number): void;
  childCount(node: number): number;
  setMeasure(node: number, fn: MeasureFn | undefined): number;
  releaseMeasure(id: number): void;
  markDirty(node: number): void;
  setEnum(node: number, prop: number, value: number): void;
  setNumber(node: number, prop: number, value: number): void;
  setLength(node: number, prop: number, slot: number, value: number, unit: number): void;
  calculate(root: number, width: number, height: number): void;
  hasNewLayout(node: number): boolean;
  paddingBottom(node: number): number;
  /** Yoga-resolved bottom margin, including percentages based on the available space before shrink-wrapping. */
  marginBottom?(node: number): number | undefined;
  /**
   * Optional bulk read: update out in place, fill moved with changed row indices and return their count.
   * Undefined leaves every buffer alone and falls back to readLayouts.
   */
  readChangedLayouts?(nodes: Uint32Array, out: Float32Array, moved: Uint32Array): number | undefined;
  readLayouts(nodes: Uint32Array, out: Float32Array): void;
}

export interface RectRun {
  /** Snap flat fills to device pixels within the batch bounds. */
  pixelSnap?: boolean;
  /** Local pixels to surface pixels at paint time, for axis-aligned snapping. */
  snapTransform?: readonly [scaleX: number, scaleY: number, offsetX: number, offsetY: number];
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  width: ArrayLike<number>;
  height: ArrayLike<number>;
  colorIndex: ArrayLike<number>;
  colors: readonly (Rgba | undefined)[];
  count: number;
  originX: number;
  originY: number;
  scale: number;
  right: number;
  bottom: number;
  radius: number;
}

export interface ImageProvider {
  get(id: string, pixelWidth?: number, pixelHeight?: number): TextureResource | undefined;
  /** Moves when what `get` shows for the id changes (a load completes, a live image is redrawn). */
  version?(id: string): number;
}

/** Copy complete command ranges from the preceding frame on this renderer. */
export interface Recording {
  /** Increases by one per frame and skips a number on submission failure. */
  readonly frame: number;
  /** Opaque boundary for the next command, valid within this frame only. */
  readonly position: number;
  /** Append [start, end) from the previous frame or return false without writing. */
  replay(start: number, end: number): boolean;
  /** Translate commands in device pixels, excluding clips matching the fixed parent. */
  replayMoved(
    start: number,
    end: number,
    dx: number,
    dy: number,
    fixed?: readonly [number, number, number, number],
  ): boolean;
}

/** Device pixels relative to the parent. Map each local point p to (x,y) +
 * A + translation + rotate(scale(p - A)); A is (anchorX * w, anchorY * h).
 * Rotation is clockwise in radians. Clip applies to local bounds. */
export interface LayerProperties {
  x: number;
  y: number;
  w: number;
  h: number;
  anchorX: number;
  anchorY: number;
  opacity: number;
  translateX: number;
  translateY: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  cornerRadius: number;
  clip: boolean;
}

export type StateBlendProperty = 'hover' | 'press' | 'focus';
export interface StateBlendTag {
  node: number;
  property: StateBlendProperty;
  model: 0 | 1;
  other: Rgba;
}

export type LayerProperty =
  | StateBlendProperty
  | 'opacity'
  | 'transform'
  | 'cornerRadius'
  | 'background'
  | 'translateX'
  | 'translateY'
  | 'scaleX'
  | 'scaleY'
  | 'rotation'
  | 'anchorX'
  | 'anchorY'
  | 'color'
  | 'borderColor'
  | 'tint'
  | 'glowPulse'
  | 'dashOffset'
  | 'fill'
  | 'progressRing'
  | 'progressBar'
  | 'mix'
  | 'moveX'
  | 'moveY';
export type ContentPatch =
  | 'radius'
  | 'background'
  | 'color'
  | 'borderColor'
  | 'focusRing'
  | 'tint'
  | 'mix'
  | 'glowPulse'
  | 'dashOffset'
  | 'fill'
  | 'progressBar'
  | 'progressRing';

/** A change in layer units. Without a spec the model takes over immediately. */
export interface LayerAnimation {
  layer: number;
  property: LayerProperty;
  target: MotionValue;
  spec?: AnimationSpec;
  from?: MotionValue;
  velocity?: MotionValue;
  id?: number;
}
export interface LayerAnimationEvent {
  phase: 'started' | 'completed' | 'interrupted';
  layer: number;
  property: LayerProperty;
  id: number;
  value: MotionValue;
  velocity: MotionValue;
}

/** Premultiplied RGBA, top-left origin, device-pixel draw coordinates. */
export interface RenderContext {
  /** Draw just one zero-based fragment at the paragraph origin. */
  textFragment?(id: number, fragment: number, x: number, y: number, scale: number, color: Rgba, emphasis: Rgba): void;
  textRun?(id: number, x: number, y: number, scale: number, color: Rgba, emphasis: Rgba): void;
  readonly recording?: Recording;
  /** Gaussian tint. Light contains the local center, sigma in pixels and floor fraction. */
  innerGlow?(
    x: number,
    y: number,
    w: number,
    h: number,
    color: Rgba,
    shape: Treatments,
    light: readonly [number, number, number, number],
    edgeFade: number,
  ): void;
  /** Optional shaped background/border. Stroke 0 fills, positive widths stroke inside. */
  surface?(
    x: number,
    y: number,
    w: number,
    h: number,
    top: Rgba,
    bottom: Rgba,
    treatment: Treatments,
    stroke: number,
  ): void;
  /** Opt in only if begin's time drives procedural shaders, not the submission clock. */
  readonly shaderClock?: true;
  /** Sample previously painted pixels through the surface mask, before its background. */
  backdrop?(x: number, y: number, w: number, h: number, shape: Treatments, sigma: number, opacity: number): void;
  /** Open an independent effect layer. Emit the repeating change only on first use or retarget. Requires closeLayer and patch. */
  beginLoop?(id: number, placement: LayerProperties, signature: string, create: () => LayerAnimation): void;
  /** Submit once with this frame. Present only on a timeline-capable layer host. */
  timeline?(command: TimelineCommand): void;
  /** Set this submission's complete animated-value bindings, even on layer reuse. */
  bind?(binding: AnimatedValueBinding): void;
  /** Immediate commands on the host's animation clock, independent of frame submission. */
  animatedValues?(commands: AnimatedValueCommand[]): void;
  /** Stage a layer change with this frame, before binding and timeline overrides. Without `patch`, only the
   * placement and the opacity of layers can change. */
  animate?(change: LayerAnimation): void;
  /** Whether the host also moves the platform's text editors in a layer. Without it, such a layer stays with
   * the painter. */
  carriesEditors?(layer: number): boolean;
  /** Tag the next color with the opposite endpoint of a node-owned interaction. */
  blend?(tag: StateBlendTag): void;
  /** Tag the next drawing primitive in the current layer. */
  patch?(kind: ContentPatch, model?: number): void;
  rects?(run: RectRun): void;
  /** Present only with layer support. Subsequent commands are in local device pixels. */
  openLayer?(id: number, layer: LayerProperties): void;
  /** Close a layer; returns true if its content matched the preceding submission. */
  closeLayer?(omitIfEmpty?: boolean): boolean;
  readonly drawCalls: number;
  readonly submittedQuads: number;
  begin(width: number, height: number, time: number, physicalWidth?: number, physicalHeight?: number): void;
  end(): void;
  dispose(): void;
  setClip(rect: [number, number, number, number] | undefined): void;
  rect(x: number, y: number, w: number, h: number, color: Rgba, radius?: number): void;
  /** Round-ended circular stroke. Direction packs the cosine and sine of
   * the arc midpoint and then of its half sweep (clockwise in device space). */
  arc?(
    cx: number,
    cy: number,
    radius: number,
    width: number,
    color: Rgba,
    direction: readonly [number, number, number, number],
  ): void;
  ring(x: number, y: number, w: number, h: number, color: Rgba, radius: number, width: number): void;
  gradient(x: number, y: number, w: number, h: number, top: Rgba, bottom: Rgba, radius?: number): void;
  image(
    texture: TextureResource,
    x: number,
    y: number,
    w: number,
    h: number,
    uv: readonly [number, number, number, number],
    tint: Rgba,
    radius?: number,
    desaturate?: number,
    darken?: number,
  ): void;
  glyph(
    font: Font,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    uv: readonly number[],
    color: Rgba,
    pxRange: number,
    weight?: number,
  ): void;
  glow(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    color: Rgba,
    falloff?: number,
    pulse?: number,
    phase?: number,
    linear?: boolean,
  ): void;
  line(x1: number, y1: number, x2: number, y2: number, width: number, color: Rgba, dash?: number, speed?: number): void;
}

export type SurfacePoint = { x: number; y: number };
/** Browser compatibility form. Native hosts normally use SurfacePoint. */
export type ClientPoint = { clientX: number; clientY: number };

/** Host interaction implementation, isolated from layout and painting. */
export interface InputDriver {
  /** Whether text fields lie over the canvas. */
  readonly editing?: boolean;
  readonly pointerPosition?: readonly [number, number] | undefined;
  onPointer: (nx: number, ny: number) => void;
  onActivity: () => void;
  readonly tooltips?: import('./tooltip.ts').TooltipStore;
  destroy(): void;
  setEnabled(enabled: boolean): void;
  afterPaint(): void;
  /** Reads changed text aloud, where the platform can. */
  announce?(text: string): void;
  focus(id: string): boolean;
  navigate(direction: 'up' | 'down' | 'left' | 'right'): boolean;
  activateFocused(): boolean;
  isPointerOverUI(point: SurfacePoint | ClientPoint): boolean;
}

export type InputFactory = (painter: Painter, commit: (callback: () => void) => void) => InputDriver;

/** Host clock and queues. Callbacks belong to this root and must be cancelled on teardown. */
export interface Scheduler {
  now(): number;
  requestFrame(callback: (now: number) => void): number;
  cancelFrame(id: number): void;
  microtask(callback: () => void): void;
}

export interface RuntimeDependencies {
  nativeText?: NativeTextProvider | undefined;
  sendValues?: (commands: AnimatedValueCommand[]) => void;
  layout: LayoutBackend;
  fonts: FontBook;
  observer?: import('../runtime/observer.ts').FrameObserver;
  input: InputFactory;
  scheduler: Scheduler;
  onError?: (error: unknown) => void;
  presentation?: ScrollPresentation;
}
