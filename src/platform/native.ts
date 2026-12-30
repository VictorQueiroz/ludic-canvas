import type { PlatformMotion } from '../runtime/types.ts';
import { nativeSemantics } from './native-semantics.ts';
import { NativeScrollPresentation } from './native-scroll.ts';
import { Font, FontBook, validateFontMetrics } from '../gfx/font.ts';
import { CommandRenderer } from './commands.ts';
import { hostEvent, type PlatformEvent, type PlatformHost } from './host.ts';
import { NativeYogaLayout, type NativeLayoutBinding } from './native-layout.ts';
import { createPortableUI, type PortableUIOptions } from './root.ts';
import { nativeImages, type ImageBridge, type NativeAssets } from './native-images.ts';
import type { UIRoot } from './root-types.ts';

interface NativeBridge extends NativeLayoutBinding, ImageBridge {
  scrollRegions?(surface: number, geometry: number[]): void;
  scrollOffset?(surface: number, id: number): number | undefined;
  /** `contentHeight`, when given, is the region's extent now, ahead of its next published geometry. */
  setScrollOffset?(surface: number, id: number, offset: number, contentHeight?: number): void;
  version: number;
  createSurface(title: string, width: number, height: number): number;
  size(surface: number): { width: number; height: number; scale: number };
  motion?(surface: number): PlatformMotion;
  listen(
    surface: number,
    callback:
      ((event: Record<string, unknown> & { type: PlatformEvent['type'] | 'close' | 'motion' }) => boolean) | null,
  ): void;
  semantics(surface: number, json: string): void;
  focus(surface: number, key: number): boolean;
  selectEditor(surface: number, key: number): boolean;
  cursor(surface: number, name: string): void;
  announce(surface: number, text: string): void;
  submit(
    surface: number,
    commands: Float32Array,
    resources: number[],
    width: number,
    height: number,
    time: number,
  ): void;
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
    Pick<PortableUIOptions, 'theme' | 'textScale' | 'motion' | 'reducedMotion' | 'profile' | 'onError'> {
  title?: string;
  width?: number;
  height?: number;
  fonts?: readonly { name: string; atlas: string; metrics: string }[];
  autoStart?: boolean;
}

export interface NativeUIRoot extends UIRoot {
  /** Straight RGBA in top-down rows. Returns a root-local Image source. */
  createImage(pixels: Uint8Array, width: number, height: number): string;
  /** Idempotent; the host retains any resources still used by submitted frames. */
  releaseImage(id: string): void;
}

export function createNativeUI(options: NativeUIOptions = {}): NativeUIRoot {
  if (typeof __ludicNative === 'undefined' || __ludicNative.version !== 1)
    throw new Error('A compatible Ludic native host is required');
  const bridge = __ludicNative;
  const surface = bridge.createSurface(options.title ?? 'Ludic Canvas', options.width ?? 720, options.height ?? 640);
  let captured: number | undefined,
    disposed = false;
  let root: UIRoot | undefined;
  let updateMotion: (() => void) | undefined;
  const syncSemantics = nativeSemantics((json) => bridge.semantics(surface, json));
  const host: PlatformHost = {
    scheduler: {
      now: () => performance.now(),
      requestFrame: (callback) => requestAnimationFrame(callback),
      cancelFrame: (id) => cancelAnimationFrame(id),
      microtask: (callback) => queueMicrotask(callback),
    },
    size: () => bridge.size(surface),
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
    subscribe(callback) {
      bridge.listen(surface, (raw) => {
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
        const event = hostEvent(raw);
        callback(event);
        return event.defaultPrevented;
      });
      return () => bridge.listen(surface, null);
    },
    syncSemantics,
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
  const provider = nativeImages(surface, bridge, options);
  const fonts = new FontBook();
  const sources = options.fonts ?? [{ name: 'default', atlas: 'default-font.png', metrics: 'default-font.json' }];
  if (sources.length < 1 || sources.length > 4) {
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
    const renderer = new CommandRenderer((frame) =>
      bridge.submit(
        surface,
        frame.commands,
        frame.resources.map((resource) => Number(resource.handle)),
        frame.width,
        frame.height,
        frame.time,
      ),
    );
    const presentation =
      bridge.scrollRegions && bridge.scrollOffset && bridge.setScrollOffset
        ? new NativeScrollPresentation(
            (geometry) => bridge.scrollRegions!(surface, geometry),
            (id) => bridge.scrollOffset!(surface, id),
            (id, offset, contentHeight) => bridge.setScrollOffset!(surface, id, offset, contentHeight),
          )
        : undefined;
    root = createPortableUI({
      ...options,
      ...(presentation ? { presentation } : {}),
      host,
      layout,
      renderer,
      fonts,
      images: provider,
      autoStart: options.autoStart ?? true,
    });
    return Object.assign(root, { createImage: provider.create, releaseImage: provider.release });
  } catch (error) {
    host.destroy();
    throw error;
  }
}
