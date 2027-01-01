export { DocText, type DocTextProps } from './doc-text.tsx';
export { createDocument, type DocumentRows, type DocumentPosition, type TextDocument } from './document.ts';
export type { TooltipStore, HoveredTooltip } from './platform/tooltip.ts';
export type { TextMetrics, TextMeasureStyle } from './runtime/text-metrics.ts';
export { withAnimation } from './runtime/reconciler.ts';
export type { Transition, TransitionSpec, AnimatableProperty } from './runtime/motion/transition-spec.ts';
export { createUI } from './root.ts';
export { createUIHost, type UIHost, type UIHostOptions, type SlowFrame } from './browser/shared-host.ts';
export type {
  UIRoot,
  UIOptions,
  CompositorOptions,
  TextSelectionOptions,
  SelectionPlatform,
  UITheme,
  FontSource,
  FrameInfo,
  NativeScrollInfo,
  LiveImage,
  ScrollDiagnostics,
} from './root.ts';
export { useLiveImage, type LiveDraw } from './live-image.ts';
export { createSystemTextMask, type SystemTextMaskOptions, type SystemTextMask } from './browser/system-text-mask.ts';
export type { FrameProfile } from './runtime/profile.ts';
export type { ReactCacheCounts } from './runtime/react-cache.ts';
export type { FrameMetrics, FrameObserver, FrameRegion, ReactWork } from './runtime/observer.ts';
export { profileRegion } from './runtime/react-profile.ts';
export type { SurfacePoint, ClientPoint } from './platform/contracts.ts';
export { rasterizeStrokeMask, type StrokeMask, type MaskStroke } from './stroke-mask.ts';
export { createScrollHandle } from './scroll.ts';
export type { ScrollHandle, ScrollSnapshot, ScrollMode } from './scroll.ts';
export { NavigationSplitView, type NavigationSplitViewProps } from './navigation-split.tsx';
export {
  VirtualFlow,
  createVirtualFlowHandle,
  type VirtualFlowProps,
  type VirtualFlowHandle,
} from './virtual-flow.tsx';
export { VirtualList, createVirtualListHandle } from './virtual-list.tsx';
export type {
  VirtualListProps,
  VirtualListHandle,
  VirtualItemKey,
  VirtualItemState,
  ScrollAlignment,
} from './virtual-list.tsx';
export { View, Text, Image, Line, RectBatch } from './primitives.ts';
export type {
  ViewProps,
  ProgressBar,
  ProgressRing,
  TextProps,
  TextSpan,
  TextSpanStyle,
  ImageProps,
  LineProps,
  RectBatchProps,
  CommonProps,
  Interactive,
  PressEvent,
  UIPointerEvent,
  UIWheelEvent,
  WheelPhase,
  UIKeyEvent,
  UICompositionEvent,
  TextCaretPlace,
  UIEvent,
  LayoutStyle,
  VisualStyle,
  TextVisualStyle,
  ImageVisualStyle,
  CornerTreatment,
  EdgeTreatment,
  EdgeEnd,
  GlowStyle,
  ViewStyle,
  TextStyleProp,
  ImageStyleProp,
  Enter,
  Exit,
  Dim,
} from './runtime/types.ts';
export { createAssetResolver } from './assets.ts';
export type { ImageAsset, ImageAssets, AssetResolver } from './assets.ts';
export type { AtlasJson, FontFamily, FontDiagnostic } from './gfx/font.ts';
export { defaultAssets } from './defaults.ts';
export type { ResourceLimits } from './resources.ts';
export { useAnimatedValue, useKeyboardInset, useUIRoot } from './context.ts';
export { TextInput, TextArea } from './text-input.tsx';
export type { TextInputProps, TextAreaProps, TextInputHandle, NativeTextStyle } from './text-input.tsx';
export { Select } from './select.tsx';
export type { SelectProps, SelectOption } from './select.tsx';
export { Button, Switch, Slider, Tab, Tabs, Dialog, ScrollArea } from './controls.tsx';
export type {
  ButtonProps,
  SwitchProps,
  SliderProps,
  SliderState,
  TabProps,
  TabItem,
  TabState,
  TabsProps,
  DialogProps,
  ScrollAreaProps,
} from './controls.tsx';
export type { NodeHandle } from './runtime/types.ts';
export {
  useTimeline,
  createTimeline,
  step,
  animate,
  sequence,
  parallel,
  stagger,
  label,
  type TimelineTarget,
  type TimelineChannel,
  type TimelineValues,
  type TimelineStepTarget,
  type TimelinePlacement,
  type TimelineItem,
  type TimelineHandle,
  type TimelineOptions,
} from './timeline.ts';

export { defaultPlatformMotion, type PlatformMotion } from './runtime/types.ts';
export {
  createMotionCompositor,
  type MotionScene,
  type MotionLayer,
  type MotionCompositor,
  type MotionCompositorOptions,
} from './browser/motion-compositor.ts';
export {
  symmetric,
  asymmetric,
  fade,
  slide,
  scale,
  combine,
  type Presence,
  type PresenceTiming,
} from './runtime/presence/transitions.ts';
