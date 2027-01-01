export { DocText, type DocTextProps } from './doc-text.tsx';
export { createDocument, type DocumentRows, type DocumentPosition, type TextDocument } from './document.ts';
export type { TooltipStore, HoveredTooltip } from './platform/tooltip.ts';
export type { TextMetrics, TextMeasureStyle } from './runtime/text-metrics.ts';
export { TextBatch } from './primitives.ts';
export type { TextBatchProps } from './runtime/types.ts';
export { TextBatchHandle, type BatchText, type BatchRect, type TextBatchContent } from './runtime/text-batch.ts';
export { withAnimation } from './runtime/reconciler.ts';
export * from './motion/index.ts';
export type { Transition, TransitionSpec, AnimatableProperty } from './runtime/motion/transition-spec.ts';
/** Platform-independent entry point. No DOM or WebGL implementations are imported. */
export { createPortableUI } from './platform/root.ts';
export type { PortableUIOptions, PortableImages } from './platform/root.ts';
export type {
  UIRoot,
  PortableUIRoot,
  PortableFocus,
  FocusTarget,
  UITheme,
  FrameInfo,
  FontSource,
  NativeScrollInfo,
  LiveImage,
  ScrollDiagnostics,
} from './platform/root-types.ts';
export type {
  NativeTextProvider,
  NativeTextRun,
  LayerProperties,
  LayerProperty,
  StateBlendProperty,
  StateBlendTag,
  LayerAnimation,
  LayerAnimationEvent,
  ContentPatch,
  LayoutBackend,
  RenderContext,
  Recording,
  TextureResource,
  ImageProvider,
  Scheduler,
  SurfacePoint,
  ClientPoint,
} from './platform/contracts.ts';
export type { PlatformHost, PlatformEvent, SemanticNode, HostKeyEvent } from './platform/host.ts';
export { ManualClock } from './testing/clock.ts';
export type { HeadlessClock, HeadlessHostOptions, TextCaretRect } from './platform/host.ts';
export { createHeadlessHost } from './platform/host.ts';
export {
  CommandRenderer,
  RecordingRenderer,
  DrawOp,
  DRAW_COMMAND_STRIDE,
  DRAW_COMMAND_VERSION,
} from './platform/commands.ts';
export type { LayerTransform, PresentedTransforms } from './platform/layer-geometry.ts';
export { RetainedLayerDecoder } from './platform/layer-decoder.ts';
export { LayerTimelinePlayer } from './platform/layer-timeline.ts';
export { LayerValuePlayer } from './platform/layer-values.ts';
export type { DrawFrame, CommandRendererOptions } from './platform/commands.ts';
export { Font, FontBook, validateFontMetrics } from './gfx/font.ts';
export type { FrameProfile } from './runtime/profile.ts';
export type { ReactCacheCounts } from './runtime/react-cache.ts';
export type { FrameMetrics, FrameObserver, FrameRegion, ReactWork } from './runtime/observer.ts';
export { profileRegion } from './runtime/react-profile.ts';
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
export { useAnimatedValue, useKeyboardInset, useUIRoot } from './context.ts';
export { TextInput, TextArea } from './text-input.tsx';
export type { TextInputProps, TextAreaProps, TextInputHandle, NativeTextStyle } from './text-input.tsx';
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
export type { Treatments } from './runtime/treatments.ts';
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
