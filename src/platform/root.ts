import { present } from '../present.ts';
import { noTooltips } from './tooltip.ts';
import { measureText } from '../runtime/text-metrics.ts';
import type { PlatformMotion } from '../runtime/types.ts';
import { createElement } from 'react';
import { UIRootContext } from '../context.ts';
import type { FontBook } from '../gfx/font.ts';
import { HostedTransitions } from '../runtime/motion/hosted-transitions.ts';
import { HostedBlends } from '../runtime/motion/hosted-blends.ts';
import { UiRuntime } from '../runtime/runtime.ts';
import type { ImageProvider, LayoutBackend, RenderContext } from './contracts.ts';
import type { PlatformHost } from './host.ts';
import { PlatformInput } from './input.ts';
import { checkPixels } from './pixels.ts';
import type { UITheme, PortableUIRoot } from './root-types.ts';

export interface PortableImages extends ImageProvider {
  readonly bytes: number;
  /** Advance on readiness, eviction or pixel changes, even at unchanged byte size.
   * Without a revision, a frame that requested images is always resubmitted. */
  readonly revision?: number;
  tick(): void;
  preload(ids: readonly string[]): Promise<void>;
  invalidate(ids?: readonly string[]): void;
  /** Pair with release. Copy RGBA synchronously and return a unique source for get(). */
  create?(pixels: Uint8Array, width: number, height: number): string;
  /** Stop resolving the source; preserve resources referenced by submitted frames. */
  release?(id: string): void;
  /** Free all provider resources, including outstanding pixel sources. */
  dispose(): void;
}

export interface PortableUIOptions {
  host: PlatformHost;
  renderer: RenderContext;
  layout: LayoutBackend;
  fonts: FontBook;
  nativeText?: import('./contracts.ts').NativeTextProvider | undefined;
  images?: PortableImages;
  theme?: Partial<UITheme>;
  textScale?: number;
  reducedMotion?: boolean;
  /** Application timing preset. A false reducedMotion here still respects host reduction. */
  motion?: PlatformMotion;
  autoStart?: boolean;
  profile?: boolean;
  observer?: import('../runtime/observer.ts').FrameObserver;
  /** Only for recording targets that preserve the last submission between frames. */
  retainFrame?: boolean;
  /** Postpone periodic maintenance, never a changed frame. */
  deferQuietPaint?: () => boolean;
  presentation?: import('../runtime/presentation.ts').ScrollPresentation;
  /** @internal The renderer's layers move on a thread of their own, and these regions scroll there. */
  hostedScrolls?: import('../runtime/motion/hosted-scrolls.ts').HostedScrolls;
  onError?: (error: unknown) => void;
}

/** Create a root from platform services. The root takes ownership of the supplied services. */
export function createPortableUI(options: PortableUIOptions): PortableUIRoot {
  const { host, renderer, layout, fonts } = options;
  const images: PortableImages = options.images ?? {
    bytes: 0,
    tick() {},
    invalidate() {},
    dispose() {},
    get(id) {
      throw new Error(`No image provider configured for ${id}`);
    },
    async preload(ids) {
      if (ids.length) throw new Error('No image provider configured');
    },
  };
  const sendValues =
    renderer.openLayer &&
    renderer.closeLayer &&
    renderer.bind &&
    host.presentedTransforms &&
    host.presentedValues &&
    !options.presentation
      ? renderer.animatedValues?.bind(renderer)
      : undefined;
  let runtime: UiRuntime;
  let input!: PlatformInput;
  try {
    if (options.nativeText && !renderer.textRun) throw new Error('Native text requires a textRun renderer');
    if (!Number.isFinite(options.textScale ?? 1) || (options.textScale ?? 1) <= 0)
      throw new Error('textScale must be positive');
    runtime = new UiRuntime({
      nativeText: options.nativeText,
      ...(sendValues ? { sendValues } : {}),
      layout,
      ...(options.presentation ? { presentation: options.presentation } : {}),
      fonts,
      scheduler: host.scheduler,
      input: (painter, commit) => (input = new PlatformInput(painter, host, commit)),
      onError: options.onError,
      ...(options.observer ? { observer: options.observer } : {}),
    });
  } catch (error) {
    try {
      layout.dispose();
    } finally {
      try {
        renderer.dispose();
      } finally {
        try {
          images.dispose();
        } finally {
          host.destroy();
        }
      }
    }
    throw error;
  }
  Object.assign(runtime.theme, options.theme);
  runtime.preferences.override = options.reducedMotion;
  let unsubscribeMotion: (() => void) | undefined;
  runtime.setTextScale(options.textScale ?? 1);
  let destroyed = false,
    running = false,
    scheduled: number | undefined,
    last: number | undefined;
  const alive = () => {
    if (destroyed) throw new Error('UI has been destroyed');
  };
  const uploads = new Set<string>();
  const retaining = options.retainFrame === true && !!renderer.recording;
  const invalidateImageFrames = () => {
    if (retaining) {
      runtime.ctx.invalidate();
      runtime.repaintAll();
    }
  };
  let painted:
    | {
        at: number;
        width: number;
        height: number;
        scale: number;
        revision: number;
        images: number | undefined;
        faces: ReturnType<FontBook['all']>;
      }
    | undefined;
  if (sendValues) runtime.ctx.presentedValues = () => present(host.presentedValues?.(), 'presented values');
  runtime.ctx.scrollPlaced = input.scrollPlaced;
  if (retaining) runtime.input.onActivity = () => runtime.ctx.invalidate();
  if (renderer.animate && renderer.blend && !options.presentation) runtime.blends = new HostedBlends();
  if (
    renderer.openLayer &&
    renderer.closeLayer &&
    renderer.animate &&
    host.presentedTransforms &&
    (options.hostedScrolls || (renderer.patch && !options.presentation))
  )
    runtime.transitions = new HostedTransitions();
  if (options.hostedScrolls) runtime.ctx.hostedScrolls = options.hostedScrolls;
  const timelines =
    renderer.timeline && renderer.openLayer && renderer.closeLayer && host.presentedTransforms
      ? runtime.ctx.timelines
      : undefined;
  timelines?.enableHost();
  const root: PortableUIRoot = {
    rendererInfo: {
      backend: 'host',
      features: [
        ...(renderer.recording ? ['recording'] : []),
        ...(renderer.textRun ? ['text-run'] : []),
        ...(timelines ? ['timelines'] : []),
      ],
      skipped: [],
    },
    tooltips: runtime.input.tooltips ?? noTooltips,
    ...(sendValues
      ? {
          animatedValueEvent(event: import('../runtime/motion/values.ts').AnimatedValueEvent) {
            if (!destroyed) runtime.ctx.animatedValues?.event(event);
          },
        }
      : {}),
    ...(timelines
      ? {
          timelineEvent(event: import('../motion/timeline.ts').TimelineEvent) {
            if (!destroyed) timelines.event(event);
          },
        }
      : {}),
    ...(runtime.blends || runtime.transitions
      ? {
          animationEvent(event: import('./contracts.ts').LayerAnimationEvent) {
            if (!destroyed) {
              runtime.blends?.event(event);
              runtime.transitions?.event(event);
            }
          },
        }
      : {}),
    render(element) {
      alive();
      runtime.render(createElement(UIRootContext.Provider, { value: root }, element));
    },
    frame(now = host.scheduler.now()) {
      alive();
      // A failed draw, suspension or callback must not leave a reusable frame.
      const previous = painted;
      painted = undefined;
      const size = host.size();
      if (
        ![size.width, size.height, size.scale, now].every(Number.isFinite) ||
        size.width < 0 ||
        size.height < 0 ||
        size.scale <= 0
      )
        throw new Error('Invalid surface dimensions or frame timestamp');
      const width = Math.round(size.width * size.scale),
        height = Math.round(size.height * size.scale);
      const frame = {
        width,
        height,
        dpr: size.scale,
        cssWidth: size.width,
        cssHeight: size.height,
        drawCalls: 0,
        contextLost: false,
        textureBytes: images.bytes,
      };
      if (!width || !height) {
        options.presentation?.setEnabled(false);
        runtime.input.setEnabled(false);
        last = undefined;
        return frame;
      }
      options.presentation?.setEnabled(true);
      runtime.input.setEnabled(true);
      images.tick();
      // A host may attach independent placement after creating the root.
      // Invalidate both retained frames and subtree replay at the boundary.
      if (!!runtime.ctx.hostPlacesLayers !== !!host.presentedTransforms) {
        runtime.ctx.hostPlacesLayers = !!host.presentedTransforms;
        runtime.repaintAll();
      }
      if (retaining && !previous) runtime.repaintAll();
      if (previous && last !== undefined) {
        const maintenance = now - previous.at >= 1000;
        const unchanged = () => {
          if (previous.revision !== runtime.revision || previous.images !== images.revision) return false;
          const faces = fonts.all();
          return (
            faces.length === previous.faces.length &&
            faces.every((font, i) => font === previous.faces[i]) &&
            !input.hasPendingFocus &&
            runtime.canRetain(Number.isFinite(images.revision))
          );
        };
        if (
          now >= last &&
          previous.width === size.width &&
          previous.height === size.height &&
          previous.scale === size.scale &&
          unchanged()
        ) {
          const postpone = maintenance && options.deferQuietPaint?.();
          alive();
          // A host callback may itself issue new scroll or resource commands.
          if ((!maintenance || (postpone && unchanged())) && !runtime.needsThumbPaint(now)) {
            last = now;
            painted = previous;
            // The compositor can move controls independently of the retained draw list.
            if (host.presentedTransforms) runtime.input.afterPaint();
            return { ...frame, textureBytes: images.bytes };
          }
        }
        if (maintenance || previous.images !== images.revision || now < last) runtime.repaintAll();
      }
      const dt = last === undefined ? 0 : Math.min(0.1, Math.max(0, now - last) / 1000);
      last = now;
      // Snapshot before callbacks: an input or commit during paint must wake the next frame.
      const current = retaining
        ? {
            at: now,
            width: size.width,
            height: size.height,
            scale: size.scale,
            revision: runtime.revision,
            images: images.revision,
            faces: fonts.all(),
          }
        : undefined;
      const profile = runtime.frame(renderer, images, fonts, frame, now, dt, options.profile);
      if (destroyed) return frame;
      painted = current;
      return {
        ...frame,
        ...(options.presentation ? { nativeScroll: { ...options.presentation.info } } : {}),
        drawCalls: renderer.drawCalls,
        textureBytes: images.bytes,
        ...(profile ? { profile } : {}),
      };
    },
    start() {
      alive();
      if (running) return;
      running = true;
      const tick = (now: number) => {
        scheduled = undefined;
        if (!running || destroyed) return;
        try {
          root.frame(now);
        } catch (error) {
          root.stop();
          if (options.onError) options.onError(error);
          else throw error;
        }
        if (running && !destroyed) scheduled = host.scheduler.requestFrame(tick);
      };
      scheduled = host.scheduler.requestFrame(tick);
    },
    stop() {
      running = false;
      painted = undefined;
      const pending = scheduled;
      scheduled = undefined;
      last = undefined;
      if (pending !== undefined) host.scheduler.cancelFrame(pending);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      uploads.clear();
      try {
        try {
          unsubscribeMotion?.();
        } finally {
          root.stop();
        }
      } finally {
        try {
          runtime.destroy();
        } finally {
          try {
            renderer.dispose();
          } finally {
            try {
              images.dispose();
            } finally {
              host.destroy();
            }
          }
        }
      }
    },
    get deviceScale() {
      alive();
      return host.size().scale;
    },
    setTextScale(scale) {
      alive();
      if (!Number.isFinite(scale) || scale <= 0) throw new Error('textScale must be positive');
      runtime.setTextScale(scale);
    },
    setReducedMotion(enabled) {
      alive();
      runtime.preferences.override = enabled;
      if (retaining) runtime.ctx.invalidate();
    },
    setMotion(motion) {
      alive();
      runtime.preferences.setMotion(motion);
      if (retaining) runtime.ctx.invalidate();
    },
    setTheme(theme) {
      alive();
      Object.assign(runtime.theme, theme);
      if (retaining) runtime.ctx.invalidate();
    },
    createImage(pixels, width, height) {
      alive();
      if (!images.create || !images.release) throw new Error('Host does not support pixel images');
      checkPixels(pixels, width, height);
      const id = images.create(pixels, width, height);
      alive();
      uploads.add(id);
      invalidateImageFrames();
      return id;
    },
    releaseImage(id) {
      if (!uploads.delete(id)) return;
      invalidateImageFrames();
      images.release?.(id);
    },
    preloadImages(ids) {
      alive();
      const ready = images.preload(ids);
      return retaining
        ? ready.finally(() => {
            if (!destroyed) runtime.ctx.invalidate();
          })
        : ready;
    },
    invalidateImages(ids) {
      alive();
      invalidateImageFrames();
      images.invalidate(ids);
    },
    focus: (id) => !destroyed && runtime.input.focus(id),
    focusWithin: (id) => !destroyed && input.focusWithin(id),
    cancelFocus: (id) => input.cancelFocus(id),
    focused: () => input.focused(),
    focusedBeforePress: () => input.focusedBeforePress(),
    navigate: (direction) => !destroyed && runtime.input.navigate(direction),
    inspectReactCaches() {
      alive();
      return runtime.inspectReactCaches();
    },
    activateFocused: () => !destroyed && runtime.input.activateFocused(),
    isPointerOverUI: (point) => !destroyed && runtime.input.isPointerOverUI(point),
    measureText(text, style) {
      alive();
      return measureText(runtime.ctx, text, style);
    },
    inspect: () => runtime.dump(),
  };
  try {
    if (options.motion) root.setMotion(options.motion);
    unsubscribeMotion = host.subscribeMotion?.((motion) => {
      if (destroyed) return;
      runtime.preferences.setHostMotion(motion);
      if (retaining) runtime.ctx.invalidate();
    });
    if (options.autoStart) root.start();
  } catch (error) {
    root.destroy();
    throw error;
  }
  return root;
}
