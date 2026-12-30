import type { TextBatchHandle } from './text-batch.ts';
// Prop types for the four host primitives of the WebGL UI. Styles mix
// Yoga layout properties with visual ones, React-Native style.

import type { ReactNode } from 'react';
import type { FontFamily } from '../gfx/font.ts';
import type { ScrollHandle, ScrollSnapshot, ScrollMode } from '../scroll.ts';
import type { EditorProps } from '../platform/editor-types.ts';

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

export interface GlowStyle {
  color: string;
  spread?: number; // px beyond the box
  falloff?: number; // 2 (wide) … 6 (tight)
  pulse?: number; // 0..1 breathing amplitude
}

export interface VisualStyle {
  opacity?: number;
  translateX?: number;
  translateY?: number;
  scale?: number;
  background?: string | [string, string]; // colour or vertical gradient
  borderColor?: string;
  borderWidth?: number;
  borderRadius?: number;
  glow?: GlowStyle;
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
  duration?: number;
}

export interface Interactive {
  /** Stable application identifier for root.focus(). */
  id?: string;
  /** Restrict this root's keyboard and focus navigation to the topmost modal subtree. */
  modal?: boolean;
  focusable?: boolean;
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
    | 'listbox'
    | 'option';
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
  hoverStyle?: Partial<VisualStyle & TextVisualStyle & ImageVisualStyle>;
  pressStyle?: Partial<VisualStyle>;
  disabled?: boolean;
  /** Accessible name; pressable nodes get an invisible DOM button mirror. */
  label?: string;
  hotkey?: string; // e.g. "1", "Escape", "Enter"
  pointerEvents?: 'auto' | 'none' | 'box-none';
  /** Block input to surfaces behind this box, including wheel input and external world hit queries. */
  block?: boolean;
  cursor?: 'pointer' | 'default' | 'text' | 'col-resize' | 'row-resize';
}

export interface UIEvent {
  preventDefault(): void;
  stopPropagation(): void;
}
/** Coordinates are CSS pixels; local coordinates include the node's inherited scale. */
export interface UIPointerEvent extends UIEvent {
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

export interface CommonProps extends Interactive {
  /** Browser text selection policy, inherited by descendants. Defaults to text, except inside controls/editors. */
  userSelect?: 'auto' | 'text' | 'none' | 'all';
  /** Called (asynchronously) when the node's laid-out size or position changes. */
  onLayout?: (box: { x: number; y: number; width: number; height: number }) => void;
  /** Milliseconds; animates opacity/transform/colour changes. */
  transition?: number;
  enter?: Enter;
  /** Draw order among siblings (higher on top). */
  zIndex?: number;
  children?: ReactNode;
}

export interface ViewProps extends CommonProps {
  style?: ViewStyle;
  /** Attach a root-local scroll store to a view with overflow: scroll. */
  scrollHandle?: ScrollHandle;
  /** Canvas window: total logical height and the logical Y corresponding to child layout Y zero. */
  scrollContent?: { height: number; origin: number };
  /** Finite CSS-pixel offset computed once at first positive viewport height. Queued commands take precedence. */
  initialScrollOffset?: (viewportHeight: number) => number;
  /** Browser presentation: auto selects supported native surfaces; canvas preserves custom input/rendering. */
  scrollMode?: ScrollMode;
  /** Coalesced layout/offset notification after the frame. */
  onScroll?: (snapshot: ScrollSnapshot) => void;
  /** 0..1 horizontal fill drawn inside the box (bars). Animated with `transition`. */
  fill?: number;
  fillColor?: string;
}

export interface TextProps extends CommonProps {
  /** UTF-16 selection or collapsed caret on hosts with native text. */
  nativeSelection?: { start: number; end: number; color: string; caretColor: string };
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
  TextProps &
  Partial<ImageProps> &
  Partial<LineProps> & { editor?: EditorProps; batch?: TextBatchHandle };
