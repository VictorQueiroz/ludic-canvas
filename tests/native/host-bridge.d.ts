// Generated from src/platform/native.ts by node tools/types/native-bridge.mjs. Do not edit.
import type { PlatformMotion } from '../../src/runtime/types.ts';
import type { DrawBridge } from '../../src/platform/native-commands.ts';
import type { CompositorBridge } from '../../src/platform/native-compositor.ts';
import type { NativeLayoutBinding } from '../../src/platform/native-layout.ts';
import type { NativeTextProvider } from '../../src/platform/contracts.ts';
import type { ImageBridge } from '../../src/platform/native-images.ts';

interface NativeBridge extends NativeLayoutBinding, ImageBridge, DrawBridge, CompositorBridge {
  shapeTextSpans?(
    surface: number,
    ...args: Parameters<NativeTextProvider['shape']>
  ): ReturnType<NonNullable<NativeTextProvider['shapeSpans']>>;
  textCaret?(surface: number, x?: number, y?: number, width?: number, height?: number): void;
  shapeText(surface: number, ...args: Parameters<NativeTextProvider['shape']>): ReturnType<NativeTextProvider['shape']>;
  releaseText(surface: number, id: number): void;
  textRange(surface: number, id: number, start: number, end: number): ReturnType<NativeTextProvider['range']>;
  textCarets(surface: number, id: number): ReturnType<NativeTextProvider['carets']>;
  scrollRegions?(surface: number, geometry: number[]): void;
  scrollOffset?(surface: number, id: number): number | undefined;
  /** `contentHeight`, when given, is the region's extent now, ahead of its next published geometry. */
  setScrollOffset?(surface: number, id: number, offset: number, contentHeight?: number): void;
  /** Only hosts preserving the presented surface may opt in. */
  retainsFrame?: boolean;
  deferQuietPaint?(): boolean;
  motion?(surface: number): PlatformMotion;
  version: number;
  createSurface(title: string, width: number, height: number): number;
  size(surface: number): { width: number; height: number; scale: number };
  presentedValues?(surface: number): ReadonlyMap<number, number>;
  presentedTransforms?(surface: number): import('../../src/platform/layer-geometry.ts').PresentedTransforms | undefined;
  listen(surface: number, callback: ((event: NativeEvent) => boolean) | null): void;
  semantics(surface: number, packet: ArrayBuffer): void;
  focus(surface: number, key: number): boolean;
  selectEditor(surface: number, key: number): boolean;
  cursor(surface: number, name: string): void;
  announce(surface: number, text: string): void;
  readAsset(name: string): string;
  destroySurface(surface: number): void;
}

declare global {
  /** The current proof host, with the `inspectNative` hook it installs for these fixtures. */
  var __ludicNative: NativeBridge &
    Required<Pick<NativeBridge, 'textCaret'>> & {
      inspectNative(): { layouts: number; nodes: number; surfaces: number };
      testQuit?(): void;
      testInput?(surface: number, name: string, x: number, y: number, value: number, delay: number): boolean;
    };
}
