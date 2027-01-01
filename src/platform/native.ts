import type { PlatformMotion } from '../runtime/types.ts';
import { nativeSemantics } from './native-semantics.ts';
import { NativeScrollPresentation } from './native-scroll.ts';
import { Font, FontBook, validateFontMetrics } from '../gfx/font.ts';
import { nativeCommands, type DrawBridge } from './native-commands.ts';
import { compositorBridge, NativeCompositor, type CompositorBridge } from './native-compositor.ts';
import { hostEvent, type PlatformHost, type RawPlatformEvent } from './host.ts';
import { NativeYogaLayout, type NativeLayoutBinding } from './native-layout.ts';
import type { LayerAnimationEvent, NativeTextProvider } from './contracts.ts';
import type { TimelineEvent } from '../motion/timeline.ts';
import type { AnimatedValueEvent } from '../runtime/motion/values.ts';
import { createPortableUI, type PortableUIOptions } from './root.ts';
import { nativeImages, type ImageBridge, type NativeAssets } from './native-images.ts';
import type { PortableUIRoot } from './root-types.ts';

type NativeEvent =
  | RawPlatformEvent
  | { type: 'close' }
  | { type: 'motion' }
  | ({ type: 'timeline' } & TimelineEvent)
  | ({ type: 'animation' } & LayerAnimationEvent)
  | ({ type: 'animatedValue' } & AnimatedValueEvent);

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
  presentedTransforms?(surface: number): import('./layer-geometry.ts').PresentedTransforms | undefined;
  listen(surface: number, callback: ((event: NativeEvent) => boolean) | null): void;
  semantics(surface: number, packet: ArrayBuffer): void;
  focus(surface: number, key: number): boolean;
  selectEditor(surface: number, key: number): boolean;
  cursor(surface: number, name: string): void;
  announce(surface: number, text: string): void;
  readAsset(name: string): string;
  destroySurface(surface: number): void;
}
declare const __ludicNative: NativeBridge;
// These queues are supplied by the native embedding, without DOM libraries.
declare const requestAnimationFrame: (callback: (now: number) => void) => number;
declare const cancelAnimationFrame: (id: number) => void;

/** Experimental macOS proof host. See docs/PORTABILITY.md for supported capabilities. */
export interface NativeUIOptions
  extends
    NativeAssets,
    Pick<PortableUIOptions, 'theme' | 'textScale' | 'motion' | 'reducedMotion' | 'profile' | 'observer' | 'onError'> {
  title?: string;
  width?: number;
  height?: number;
  fonts?: readonly { name: string; atlas: string; metrics: string }[];
  /** Requires host shaping and text-run commands. */
  nativeText?: boolean;
  autoStart?: boolean;
}

export interface NativeUIRoot extends PortableUIRoot {}

export function createNativeUI(options: NativeUIOptions = {}): NativeUIRoot {
  if (typeof __ludicNative === 'undefined' || __ludicNative.version !== 1)
    throw new Error('A compatible Ludic native host is required');
  const bridge = __ludicNative;
  const shapeSpans =
    bridge.textVersion === 2 && bridge.drawVersion === 2 && typeof bridge.shapeTextSpans === 'function'
      ? bridge.shapeTextSpans
      : undefined;
  if (
    options.nativeText &&
    ((bridge.textVersion !== 1 && !shapeSpans) ||
      ![bridge.shapeText, bridge.textRange, bridge.releaseText, bridge.textCarets].every(
        (method) => typeof method === 'function',
      ))
  )
    throw new Error('Native text unavailable');
  const surface = bridge.createSurface(options.title ?? 'Ludic Canvas', options.width ?? 720, options.height ?? 640);
  let captured: number | undefined,
    disposed = false;
  let root: PortableUIRoot | undefined;
  let updateMotion: (() => void) | undefined;
  const threaded = compositorBridge(bridge);
  const compositor = threaded && new NativeCompositor(threaded, surface, () => performance.now());
  const settled = (event: LayerAnimationEvent) => root?.animationEvent?.(event);
  const syncSemantics = nativeSemantics((packet) => bridge.semantics(surface, packet));
  // Optional capabilities are negotiated once per surface.
  const presentedValues = bridge.presentedValues?.bind(bridge),
    presentedTransforms = bridge.presentedTransforms?.bind(bridge),
    textCaret = bridge.textCaret?.bind(bridge),
    scrollRegions = bridge.scrollRegions?.bind(bridge),
    scrollOffset = bridge.scrollOffset?.bind(bridge),
    setScrollOffset = bridge.setScrollOffset?.bind(bridge);
  const host: PlatformHost = {
    scheduler: {
      now: () => performance.now(),
      requestFrame: (callback) => requestAnimationFrame(callback),
      cancelFrame: (id) => cancelAnimationFrame(id),
      microtask: (callback) => queueMicrotask(callback),
    },
    size() {
      // Every frame starts here.
      compositor?.settle(settled);
      return bridge.size(surface);
    },
    ...(presentedValues ? { presentedValues: () => presentedValues(surface) } : {}),
    ...(presentedTransforms ? { presentedTransforms: () => presentedTransforms(surface) } : {}),
    ...(compositor ? { presentedTransforms: () => compositor.presentedTransforms() } : {}),
    subscribe(callback) {
      bridge.listen(surface, (raw) => {
        if (raw.type === 'animatedValue') {
          root?.animatedValueEvent?.(raw);
          return true;
        }
        if (raw.type === 'timeline') {
          root?.timelineEvent?.(raw);
          return true;
        }
        if (raw.type === 'animation') {
          root?.animationEvent?.(raw);
          return true;
        }
        if (raw.type === 'close') {
          root?.destroy();
          return true;
        }
        if (raw.type === 'motion') {
          updateMotion?.();
          return true;
        }
        // A rejected controlled edit must restore the previous value even when the model did not change.
        if (raw.type === 'edit' || raw.type === 'focus' || raw.type === 'blur') syncSemantics.invalidate();
        compositor?.settle(settled);
        const event = hostEvent(raw);
        callback(event);
        return event.defaultPrevented;
      });
      return () => bridge.listen(surface, null);
    },
    subscribeMotion(listener) {
      const read = bridge.motion?.bind(bridge);
      if (read) {
        updateMotion = () => listener(read(surface));
        updateMotion();
      }
      return () => {
        updateMotion = undefined;
      };
    },
    syncSemantics(nodes) {
      compositor?.placeFields(nodes);
      syncSemantics(nodes);
    },
    ...(textCaret && {
      syncTextCaret: (caret) =>
        caret ? textCaret(surface, caret.x, caret.y, caret.width, caret.height) : textCaret(surface),
    }),
    focus: (key) => bridge.focus(surface, key ?? 0),
    focusSurface: () => {
      bridge.focus(surface, 0);
    },
    selectEditor: (key) => bridge.selectEditor(surface, key),
    setCursor: (cursor) => bridge.cursor(surface, cursor),
    capturePointer: (id) => {
      captured = id;
    },
    hasPointerCapture: (id) => captured === id,
    releasePointer: (id) => {
      if (captured === id) captured = undefined;
    },
    announce: (text) => bridge.announce(surface, text),
    destroy() {
      if (disposed) return;
      disposed = true;
      bridge.destroySurface(surface);
    },
  };
  const images: ImageBridge = compositor
    ? {
        loadImage: (...args) => bridge.loadImage(...args),
        // A picture on its way can still show it.
        releaseImage: (_surface, handle) => compositor.release(handle),
      }
    : bridge;
  const provider = nativeImages(surface, images, options);
  const fonts = new FontBook();
  const nativeText: NativeTextProvider | undefined = options.nativeText
    ? {
        ...(shapeSpans ? { shapeSpans: shapeSpans.bind(bridge, surface) } : {}),
        shape: (...args) => bridge.shapeText(surface, ...args),
        release: (id) => bridge.releaseText(surface, id),
        range: (id, start, end) => bridge.textRange(surface, id, start, end),
        carets: (id) => bridge.textCarets(surface, id),
      }
    : undefined;
  const sources = nativeText
    ? []
    : (options.fonts ?? [{ name: 'default', atlas: 'default-font.png', metrics: 'default-font.json' }]);
  if ((!nativeText && sources.length < 1) || sources.length > 4) {
    host.destroy();
    throw new Error('Provide between one and four font atlases');
  }
  try {
    let fontBytes = 0;
    for (const [index, source] of sources.entries()) {
      const metrics = validateFontMetrics(JSON.parse(bridge.readAsset(source.metrics)));
      const texture = bridge.loadImage(surface, source.atlas);
      fontBytes += texture.bytes;
      if (fontBytes > 64 * 1024 * 1024) throw new Error('Font atlases exceed 64 MiB');
      if (metrics.atlas.width !== texture.width || metrics.atlas.height !== texture.height)
        throw new Error('Atlas dimensions disagree with metrics');
      fonts.add(new Font(source.name, index, metrics, texture));
    }
    const layout = new NativeYogaLayout(bridge);
    const renderer = compositor?.renderer ?? nativeCommands(bridge, surface);
    const presentation =
      compositor?.presentation ??
      (scrollRegions && scrollOffset && setScrollOffset
        ? new NativeScrollPresentation(
            (geometry) => scrollRegions(surface, geometry),
            (id) => scrollOffset(surface, id),
            (id, offset, contentHeight) => setScrollOffset(surface, id, offset, contentHeight),
          )
        : undefined);
    root = createPortableUI({
      ...options,
      // A compositor keeps its last picture.
      retainFrame: bridge.retainsFrame === true || !!compositor,
      deferQuietPaint: () => bridge.deferQuietPaint?.() ?? false,
      ...(presentation ? { presentation } : {}),
      ...(compositor ? { hostedScrolls: compositor.scrolls } : {}),
      host,
      layout,
      renderer,
      fonts,
      nativeText,
      images: provider,
      autoStart: options.autoStart ?? true,
    });
    return root;
  } catch (error) {
    host.destroy();
    throw error;
  }
}
