import type { TextBatchHandle } from './text-batch.ts';
// Prop types for the four host primitives of the WebGL UI. Styles mix
// Yoga layout properties with visual ones, React-Native style.

import type { AnimationSpec, KeyframesSpec } from '../motion/spec.ts';
import type { ReactNode, Ref } from 'react';
import type { FontFamily } from '../gfx/font.ts';
import type { ScrollHandle, ScrollSnapshot, ScrollMode } from '../scroll.ts';
import type { EditorProps, PickerProps } from '../platform/editor-types.ts';
import type { Transition, TransitionSpec } from './motion/transition-spec.ts';

export interface PlatformMotion {
  duration: number;
  curve: readonly [number, number, number, number];
  reducedMotion: boolean;
  /** The spring a parameterless spring spec takes; defaultMotion's when absent. */
  spring?: { response: number; dampingFraction: number };
  /**
   * Multiplies every duration, as Android's animator duration scale does; 0 turns
   * animations off. 1 when absent.
   */
  animationScale?: number;
}

export const defaultPlatformMotion: PlatformMotion = {
  duration: 250,
  curve: [0.25, 0.1, 0.25, 1],
  reducedMotion: false,
  spring: { response: 500, dampingFraction: 1 },
  animationScale: 1,
};

export type Dim = number | `${number}%` | 'auto';

export interface LayoutStyle {
  display?: 'flex' | 'none';
  position?: 'relative' | 'absolute';
  flexDirection?: 'row' | 'column' | 'row-reverse' | 'column-reverse';
  justifyContent?: 'flex-start' | 'center' | 'flex-end' | 'space-between' | 'space-around' | 'space-evenly';
  alignItems?: 'flex-start' | 'center' | 'flex-end' | 'stretch' | 'baseline';
  alignSelf?: 'auto' | 'flex-start' | 'center' | 'flex-end' | 'stretch' | 'baseline';
  alignContent?: 'flex-start' | 'center' | 'flex-end' | 'stretch' | 'space-between' | 'space-around';
  flexWrap?: 'nowrap' | 'wrap' | 'wrap-reverse';
  overflow?: 'visible' | 'hidden' | 'scroll';
  flex?: number;
  flexGrow?: number;
  flexShrink?: number;
  flexBasis?: Dim;
  aspectRatio?: number;
  width?: Dim;
  height?: Dim;
  minWidth?: Dim;
  minHeight?: Dim;
  maxWidth?: Dim;
  maxHeight?: Dim;
  top?: Dim;
  left?: Dim;
  right?: Dim;
  bottom?: Dim;
  margin?: Dim;
  marginX?: Dim;
  marginY?: Dim;
  marginTop?: Dim;
  marginBottom?: Dim;
  marginLeft?: Dim;
  marginRight?: Dim;
  padding?: Dim;
  paddingX?: Dim;
  paddingY?: Dim;
  paddingTop?: Dim;
  paddingBottom?: Dim;
  paddingLeft?: Dim;
  paddingRight?: Dim;
  gap?: number;
  rowGap?: number;
  columnGap?: number;
}

export interface CornerTreatment {
  shape: 'round' | 'scoop';
  radius: number;
}

export interface EdgeEnd {
  shape: 'flare';
  radius: number;
}

export interface EdgeTreatment {
  /** Left to right for horizontal edges, top to bottom for vertical edges. */
  start?: EdgeEnd;
  end?: EdgeEnd;
  /** Omit this edge's straight stroke, retaining the arcs joining stroked sides. */
  border?: boolean;
}

export interface GlowStyle {
  color: string;
  spread?: number; // px beyond the box
  /** Vertical glow displacement in logical units, positive down. Does not move the box. */
  offsetY?: number;
  /** Linear fades from full strength at the center to zero at the ellipse edge, ignoring falloff. Defaults to Gaussian. */
  profile?: 'gaussian' | 'linear';
  falloff?: number; // 2 (wide) … 6 (tight)
  pulse?: number; // 0..1 breathing amplitude
}

export interface VisualStyle<T = number | import('./motion/animated-value.ts').AnimatedNode> {
  opacity?: T;
  translateX?: T;
  translateY?: T;
  scale?: T;
  /** Axis factors multiply scale. Inline renderers use their geometric mean. */
  scaleX?: T;
  scaleY?: T;
  /** Clockwise radians on layer-capable renderers. */
  rotate?: T;
  /** Transform pivot in box fractions. Defaults to the center (0.5). */
  anchorX?: number;
  anchorY?: number;
  background?: string | [string, string]; // colour or vertical gradient
  borderColor?: string;
  borderWidth?: number;
  borderRadius?: number;
  /** Independent background and border arcs. Omitted corners use borderRadius. */
  corners?: Partial<Record<'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight', CornerTreatment>>;
  /** Edge flares extend outside the layout box; horizontal ends take precedence. */
  edges?: Partial<Record<'top' | 'right' | 'bottom' | 'left', EdgeTreatment>>;
  glow?: GlowStyle;
  /** Blur earlier canvas pixels under the background. Positive radius in local points.
   * Use a translucent fill. Unsupported renderers omit the blur. */
  backdropBlur?: number;
  /** Gaussian tint under the border. Center, sigma and plain-box edge fade are
   * local points. Without a tracked pointer only the floor remains. */
  innerGlow?: { sigma: number; color: string; floor?: number; edgeFade?: number } & (
    { followPointer: true } | { followPointer?: false; x: number; y: number }
  );
  breathe?: number; // 0..1 slow opacity oscillation
}

export interface TextVisualStyle {
  color?: string;
  emphasisColor?: string;
  /** Registered face name or explicit ordered fallback chain (maximum four). */
  fontFamily?: FontFamily;
  /** Apply atlas pair kerning. Default: normal. This does not enable script shaping. */
  fontKerning?: 'normal' | 'none';
  fontSize?: number;
  lineHeight?: number;
  letterSpacing?: number; // em
  textAlign?: 'left' | 'center' | 'right';
  textTransform?: 'none' | 'uppercase';
  weight?: number; // -0.1 … 0.15 SDF bias (thicker/thinner)
  shadow?: boolean;
  /** Atlas text only. Omit for legacy word wrapping; none still honors explicit newlines. */
  textWrap?: 'normal' | 'anywhere' | 'none';
  maxLines?: number;
  /** Truncated maxLines text can end with an ellipsis. Default: clip. */
  textOverflow?: 'clip' | 'ellipsis';
}

export interface ImageVisualStyle {
  tint?: string;
  fit?: 'cover' | 'contain' | 'fill';
  flipX?: boolean;
  flipY?: boolean;
  focusX?: number; // 0..1 crop focus for cover
  focusY?: number;
  desaturate?: number;
  darken?: number;
}

export type ViewStyle = LayoutStyle & VisualStyle;
export type TextStyleProp = LayoutStyle & VisualStyle & TextVisualStyle;
export type ImageStyleProp = LayoutStyle & VisualStyle & ImageVisualStyle;

export interface Enter {
  opacity?: number;
  translateX?: number;
  translateY?: number;
  scale?: number;
  delay?: number;
  duration?: number | 'platform';
  edge?: 'top' | 'bottom' | 'left' | 'right';
  animation?: Exclude<AnimationSpec, KeyframesSpec>;
  reducedMotion?: 'instant' | 'crossfade' | 'keep';
}
export type Exit = Enter;

export interface Interactive {
  /** Stable application identifier for root.focus(). */
  id?: string;
  /** Restrict this root's keyboard and focus navigation to the topmost modal subtree. */
  modal?: boolean;
  focusable?: boolean;
  /** Portable hosts: take focus once on the first eligible paint. */
  autoFocus?: boolean;
  /** Portable hosts: remember the last focused descendant for focusWithin. */
  focusScope?: boolean;
  role?:
    | 'textbox'
    | 'button'
    | 'checkbox'
    | 'radio'
    | 'slider'
    | 'switch'
    | 'tab'
    | 'tablist'
    | 'dialog'
    | 'region'
    | 'list'
    | 'listitem'
    | 'listbox'
    | 'option'
    | 'combobox'
    | 'menu'
    | 'menubar'
    | 'menuitem'
    | 'tree'
    | 'treeitem'
    | 'grid'
    | 'row'
    | 'columnheader'
    | 'gridcell'
    | 'presentation'
    | 'progressbar'
    | 'tooltip';
  /** Controls remain programmatically focusable with -1. Default: 0. */
  tabIndex?: 0 | -1;
  orientation?: 'horizontal' | 'vertical';
  checked?: boolean;
  expanded?: boolean;
  selected?: boolean;
  /** A listbox may have multiple selected options. */
  multiSelectable?: boolean;
  /** Logical collection position and size when only a window is mounted. */
  positionInSet?: number;
  setSize?: number;
  onFocus?: () => void;
  onBlur?: () => void;
  /** Return true when logical navigation was accepted; focus may settle in the next frame. */
  onNavigate?: (direction: 'up' | 'down' | 'left' | 'right') => boolean;
  valueMin?: number;
  valueMax?: number;
  valueNow?: number;
  valueText?: string;
  onPointerDown?: (event: UIPointerEvent) => void;
  onPointerMove?: (event: UIPointerEvent) => void;
  onPointerUp?: (event: UIPointerEvent) => void;
  onPointerCancel?: (event: UIPointerEvent) => void;
  /** Bubbles through the frontmost input surface's ancestors. Cancel to override built-in scrolling. */
  onWheel?: (event: UIWheelEvent) => void;
  /** On supporting native hosts, keep vertical scrolling while handling horizontal wheel input. */
  wheelSideways?: boolean;
  /** Preedit text from a portable host input method, distinct from key presses. */
  onComposition?: (event: UICompositionEvent) => void;
  /** Local position of a portable control's input-method caret. */
  textCaret?: TextCaretPlace | (() => TextCaretPlace);
  onKeyDown?: (event: UIKeyEvent) => void;
  onPress?: () => void;
  onHover?: (hovered: boolean) => void;
  /** Style overrides blended in while hovered / pressed / focused. */
  hoverStyle?: Partial<VisualStyle<number> & TextVisualStyle & ImageVisualStyle>;
  pressStyle?: Partial<VisualStyle<number>>;
  disabled?: boolean;
  /** Names a control: a pressable or focusable node takes the keyboard only with a label, its own or its text's. */
  label?: string;
  hotkey?: string; // e.g. "1", "Escape", "Enter"
  pointerEvents?: 'auto' | 'none' | 'box-none';
  /** Block input to surfaces behind this box, including wheel input and external world hit queries. */
  block?: boolean;
  /** Text reported through the root tooltip store. Applications own delays and rendering. */
  tooltip?: string;
  cursor?: 'pointer' | 'default' | 'text' | 'col-resize' | 'row-resize';
}

export interface UIEvent {
  preventDefault(): void;
  stopPropagation(): void;
}
/** Coordinates are CSS pixels; local coordinates include the node's inherited scale. */
export interface UIPointerEvent extends UIEvent {
  /** Surface pixels per logical horizontal unit at the current event target. */
  scaleX?: number;
  x: number;
  y: number;
  localX: number;
  localY: number;
  pointerId: number;
  pointerType: string;
  /** Captured pointer velocity in logical pixels per second; zero on press or after a pause. */
  velocityX?: number;
  velocityY?: number;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  button: number;
  buttons: number;
}
export type WheelPhase = 'none' | 'mayBegin' | 'began' | 'changed' | 'ended' | 'cancelled';

/** Wheel input; deltas retain browser units. This is input, not a notification of a changed scroll offset. */
export interface UIWheelEvent extends UIEvent {
  /** Coordinates relative to the canvas, in CSS pixels. */
  x: number;
  y: number;
  /** Coordinates in the current callback's element, before visual transforms. */
  localX: number;
  localY: number;
  deltaX: number;
  deltaY: number;
  deltaZ: number;
  /** 0 = pixels, 1 = lines, 2 = pages. No normalization is applied. */
  deltaMode: number;
  /** Direct and inertial gestures can overlap, and phase changes may have zero delta. */
  phase: WheelPhase;
  momentumPhase: WheelPhase;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  /** True once a callback cancels the default, even if the browser event is not cancelable. */
  readonly defaultPrevented: boolean;
}
export interface TextCaretPlace {
  x: number;
  y: number;
  height: number;
}

/** The input method's text still being composed, and its own selection inside it in code points. */
export interface UICompositionEvent {
  text: string;
  start: number;
  length: number;
  stopPropagation(): void;
}
export interface UIKeyEvent extends UIEvent {
  key: string;
  code: string;
  repeat: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/** A node ref identifies the mounted primitive in its own root. */
export interface NodeHandle {
  readonly id: number;
}

export interface CommonProps extends Interactive {
  ref?: Ref<NodeHandle>;
  /** Browser text selection policy, inherited by descendants. Defaults to text, except inside controls/editors. */
  userSelect?: 'auto' | 'text' | 'none' | 'all';
  /** Called (asynchronously) when the node's laid-out size or position changes. */
  onLayout?: (box: { x: number; y: number; width: number; height: number }) => void;
  /** Milliseconds, a motion spec or per-property map. Omitted map entries change immediately. */
  transition?: Transition;
  enter?: Enter;
  /** Leave layout immediately and animate the last painted subtree without input. */
  exit?: Exit;
  /** Animate changes to the layout position relative to the parent, except viewport resizes. */
  move?: TransitionSpec;
  /** Draw order among siblings (higher on top). */
  zIndex?: number;
  children?: ReactNode;
}

/** A press. On a link, prevent the default to stay on the page. */
export interface PressEvent {
  preventDefault(): void;
}

export interface ViewProps extends Omit<CommonProps, 'role' | 'onPress'> {
  /** A `heading` needs a `level`. A `link` needs an `href`. */
  role?: Interactive['role'] | 'heading' | 'link';
  /** From 1 to 6. Only for a heading. */
  level?: 1 | 2 | 3 | 4 | 5 | 6;
  /** A relative, HTTP or HTTPS address. Only for a link. */
  href?: string;
  /** Not for a heading. Links always pass the event; other roles pass none. */
  onPress?: (event?: PressEvent) => void;
  /** Keep this subtree in its own local display list on retained-layer hosts. Inline otherwise. */
  layer?: boolean;
  /** Opt into reuse for layout-only cells. Unsupported styles use normal painting. */
  reusePaint?: boolean;
  style?: ViewStyle;
  /** Attach a root-local scroll store to a view with overflow: scroll. */
  scrollHandle?: ScrollHandle;
  /**
   * The axis an `overflow: 'scroll'` region scrolls along; 'vertical' by default. A horizontal region scrolls
   * on the canvas. Lay its children out in a row so that they can be wider than the region.
   */
  scrollAxis?: 'vertical' | 'horizontal';
  /** Mirror this region's clamped offset in CSS pixels before paint. Use one value per region. */
  scrollValue?: import('./motion/animated-value.ts').AnimatedValue;
  /** Coast after a canvas touch drag, handing residual travel to participating ancestors. On in browsers, off elsewhere. */
  touchMomentum?: boolean;
  /** Canvas window: total logical height and the logical Y corresponding to child layout Y zero. */
  scrollContent?: { height: number; origin: number };
  /** Finite CSS-pixel offset computed once at the first positive viewport size along the axis. Queued commands take precedence. */
  initialScrollOffset?: (viewportSize: number) => number;
  /** Ease mouse wheel notches and keyboard steps on canvas. Trackpads stay direct. Does not enable keyboard focus. */
  smoothScrollSteps?: boolean;
  /** Browser presentation: auto selects supported native surfaces; canvas preserves custom input/rendering. */
  scrollMode?: ScrollMode;
  /**
   * Make a scroll region focusable and handle unclaimed arrows, page keys, Space, Home and End. Off by default.
   * A horizontal region takes the left and right arrows, and the other keys only when no vertical region is around it.
   */
  keyboardScroll?: boolean;
  /** Coalesced layout/offset notification after the frame. */
  onScroll?: (snapshot: ScrollSnapshot) => void;
  /** 0..1 horizontal fill drawn inside the box (bars). Animated with `transition`. */
  fill?: number;
  fillColor?: string;
  /** Fill from the left. Without a value, sweep a short bit or pulse in place under reduced motion. */
  progressBar?: ProgressBar;
  /** Clockwise from the top. Without a value, turn a three-quarter arc in place. */
  progressRing?: ProgressRing;
}

export interface ProgressBar {
  /** Fraction in [0, 1]. Uses transition.progress, defaulting to 200 ms without a transition. */
  value?: number;
  /** Defaults to the theme emphasis color. */
  color?: string;
}

export interface ProgressRing extends ProgressBar {
  /** Defaults to the indicator color at quarter opacity. */
  trackColor?: string;
  /** Stroke width in logical units, limited to half the diameter. */
  width?: number;
}

/** Values a span leaves out come from the spans under it, then from its Text. */
export interface TextSpanStyle {
  color?: string;
  /** Registered face name or explicit ordered fallback chain (maximum four). */
  fontFamily?: FontFamily;
  fontSize?: number;
  letterSpacing?: number; // em
  /** Multiplies the face's natural line height. Zero keeps the span from changing its line. */
  lineHeight?: number;
  weight?: number; // -0.1 … 0.15 SDF bias
  textDecoration?: 'none' | 'underline' | 'line-through';
  /** Default: the span's text color. */
  textDecorationColor?: string;
  /** Filled behind the span on each line it touches. */
  background?: string;
  borderRadius?: number;
  /** Room before the span's first character and after its last, inside the background. */
  paddingX?: number;
  /** Extends the background without changing the line. */
  paddingY?: number;
}
/** UTF-16 indexes in the Text's children; `end` is exclusive. */
export interface TextSpan {
  start: number;
  end: number;
  style: TextSpanStyle;
}

export interface TextProps extends CommonProps {
  /**
   * Restyles ranges of the text within one line-breaking context. Spans can nest or overlap; a later
   * one wins. Native text requires a span-capable provider and renderer.
   */
  spans?: readonly TextSpan[];
  /** UTF-16 selection or collapsed caret on hosts with native text. */
  nativeSelection?: { start: number; end: number; color: string; caretColor: string };
  /** Opt into reuse for plain atlas or native labels. Unsupported styles use normal painting. */
  reusePaint?: boolean;
  style?: TextStyleProp;
  /** Parse **emphasis** markup. */
  rich?: boolean;
  /** Announce changes to screen readers (aria-live). */
  announce?: boolean;
}

export interface ImageProps extends CommonProps {
  src: string | undefined;
  /** Optional second image cross-faded on top by `mix` (0..1). */
  src2?: string | undefined;
  mix?: number;
  style?: ImageStyleProp;
}

export interface LineProps extends CommonProps {
  from: [number, number];
  to: [number, number];
  /** Interpret from/to as fractions of the parent's box instead of pixels. */
  relative?: boolean;
  width?: number;
  color?: string;
  dash?: number;
  speed?: number;
}

/**
 * Rows of text in one style with rectangles under them, drawn without a node per piece: an editor
 * whose keys must not cost a React render and a layout. The owner fills `batch`, in the batch's own
 * coordinates, and the next frame draws it. It takes its size from `style`, never from its text, and
 * does no hit testing. It needs a native text provider.
 */
export interface TextBatchProps extends CommonProps {
  style?: TextStyleProp;
  batch: TextBatchHandle;
}

/**
 * Many rectangles from packed columns, drawn as `Rect` records without a node per rectangle: flame
 * graphs, heat maps and timelines. Rectangle `i` is (`x[i]`, `y[i]`, `width[i]`, `height[i]`) in
 * the batch's own coordinates, filled with `palette[colorIndex[i]]`. Rectangles are clipped to the
 * batch's box and those outside it are skipped. The batch draws nothing else and does no hit
 * testing: its pointer events carry the local point, and the caller finds the rectangle there.
 * A theme change recolors through `palette` alone. Columns changed in place need a new `version`.
 */
export interface RectBatchProps extends CommonProps {
  /** Snap flat fills to device pixels at paint time, keeping hairlines visible inside the batch.
   * Rounded corners, rotation and reflected layers skip snapping. Subsequent compositor transforms move the painted result. */
  pixelSnap?: boolean;
  style?: ViewStyle;
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  width: ArrayLike<number>;
  height: ArrayLike<number>;
  /** Indexes into `palette`; one out of range, or a transparent color, skips the rectangle. */
  colorIndex: ArrayLike<number>;
  /** Colors, such as theme tokens' values. */
  palette: readonly string[];
  /** How many rectangles to draw; the shortest column by default. */
  count?: number;
  /** Corner radius of every rectangle. */
  radius?: number;
  /** Changes when the columns change in place, so the batch draws again. */
  version?: number;
}

export type HostType = 'view' | 'text' | 'image' | 'line' | 'rects' | 'texts';
export type AnyProps = ViewProps &
  Omit<TextProps & Partial<ImageProps> & Partial<LineProps>, 'role' | 'onPress'> & {
    editor?: EditorProps;
    picker?: PickerProps;
    batch?: TextBatchHandle;
  };
