// The host primitives, typed as components. Like React Native's <View>,
// each is just a host type string; the reconciler maps it to a HostNode.

import type { ComponentType } from 'react';
import type { HostType, ImageProps, LineProps, RectBatchProps, TextProps, ViewProps } from './runtime/types.ts';

/** What the reconciler accepts: the tag itself, carrying the props its host node reads. */
type HostTag<Tag extends HostType, Props> = Tag & ComponentType<Props>;

export const View: ComponentType<ViewProps> = 'view' as HostTag<'view', ViewProps>;
export const TextBatch: ComponentType<import('./runtime/types.ts').TextBatchProps> = 'texts' as HostTag<
  'texts',
  import('./runtime/types.ts').TextBatchProps
>;
export const Text: ComponentType<TextProps> = 'text' as HostTag<'text', TextProps>;
export const Image: ComponentType<ImageProps> = 'image' as HostTag<'image', ImageProps>;
export const RectBatch: ComponentType<RectBatchProps> = 'rects' as HostTag<'rects', RectBatchProps>;
export const Line: ComponentType<LineProps> = 'line' as HostTag<'line', LineProps>;

export type { ImageProps, LineProps, RectBatchProps, TextProps, ViewProps } from './runtime/types.ts';
