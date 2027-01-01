import { present } from './present.ts';
import { noTooltips } from './platform/tooltip.ts';
import { measureText } from './runtime/text-metrics.ts';
import type { PlatformMotion } from './runtime/types.ts';
import { loadFontJson } from './gfx/font-loading.ts';
import { createElement, type ReactNode } from 'react';
import { UIRootContext } from './context.ts';
import { createAssetResolver, type AssetResolver, type ImageAssets } from './assets.ts';
import { defaultAssets } from './defaults.ts';
import { acquireWebGL, isWebGL2 } from './gfx/webgl.ts';
import { UiBatch } from './gfx/batch.ts';
import { Font, FontBook, validateFontMetrics, type AtlasJson, type FontDiagnostic } from './gfx/font.ts';
import { parseColor } from './gfx/gl.ts';
import type { GpuBatch } from './gfx/webgpu/batch.ts';
import { CurrentTextures, TextureStore, webGLTextures } from './gfx/textures.ts';
import { UiRuntime } from './runtime/runtime.ts';
import type { UIRoot, UITheme, FrameInfo, FontSource } from './platform/root-types.ts';
export type {
  UIRoot,
  UITheme,
  FrameInfo,
  FontSource,
  NativeScrollInfo,
  LiveImage,
  ScrollDiagnostics,
} from './platform/root-types.ts';
import { InputSystem } from './runtime/input.ts';
import { selectionStyle } from './browser/selection-style.ts';
import { backingLimit, managedBacking } from './browser/backing.ts';
import { KeyboardInset } from './browser/keyboard.ts';
import { YogaLayout } from './wasm/layout.ts';
import type { CompositorSurface } from './browser/compositor/surface.ts';
import { HostedScrolls } from './runtime/motion/hosted-scrolls.ts';
import { HostedTransitions } from './runtime/motion/hosted-transitions.ts';
import type { LayerAnimationEvent, RenderContext } from './platform/contracts.ts';
import { surfacePlacement, watchSurface } from './browser/surface-activity.ts';
import { NativeScrollManager, webGPUScrollDiagnostics } from './browser/native-scroll.ts';
import { NATIVE_SCROLL_BUDGET } from './browser/native-scroll-plan.ts';
import type { ScrollMode } from './scroll.ts';
import { defaultResourceLimits, fetchBytes, throwIfAborted, type ResourceLimits } from './resources.ts';

/** Presentation of browser text highlights and touch controls. */
export type SelectionPlatform = 'ios' | 'android' | 'desktop';

export interface TextSelectionOptions {
  /** Canvas highlight color, in the same format as Text colors. */
  color?: string;
  /** CSS color for the touch handles. */
  handleColor?: string;
  /** Override the detected platform palette and touch controls, not browser hit testing. */
  platform?: SelectionPlatform;
}

export interface CompositorOptions {
  /** Draw in a worker even without a graphics card. That can delay what is typed, so it is off by default. */
  software?: boolean;
  /** WebAssembly URL. Defaults to the bundled compositor. */
  module?: string;
}

/** Browser root configuration. Game state and image content stay application-owned. */
export interface UIOptions {
  /** Set false to disable canvas text selection without disabling native editing. */
  textSelection?: boolean | TextSelectionOptions;
  canvas: HTMLCanvasElement;
  /** How regions scroll unless they say otherwise. Default: canvas. auto uses the browser's own scrolling where it can. */
  scrollMode?: ScrollMode;
  /**
   * Trackpad scrolling past the end of a canvas-scrolled region stretches it and springs back, as the system's
   * scroll views do (natively scrolled regions get the browser's own). Default: on macOS and iOS.
   */
  elasticScroll?: boolean;
  /** Opt in to clipped edge stretch on native tiles for cancelable wheel and touch pulls. Off by default. */
  nativeElasticScroll?: boolean;

  /** Estimated RGBA budget for native scroll tiles per root. Default: 16 MiB; excludes GPU/browser overhead. */
  nativeScrollBudgetBytes?: number;
  /** WebGL 1 by default. 'auto' tries WebGL 2 before WebGL 1, preferring WebGPU first with explicit canvas scrolling and no shared context. */
  renderer?: 'auto' | 'webgl1' | 'webgl2' | 'webgpu';
  /**
   * Experimental. Draw in a worker, where layers that animate their `opacity`, `translateX`, `translateY`, `scale`,
   * `rotate` or anchor, touch coasts and smooth scroll steps keep moving while the page is busy. Off by default.
   * Where a browser cannot do that, `renderer` draws instead, and `rendererInfo.skipped` says why. It uses canvas scrolling, and cannot use `context`.
   */
  compositor?: boolean | CompositorOptions;
  /** Existing WebGL 1 or WebGL 2 context. Draw UI last and restore engine state before its next pass. */
  context?: WebGLRenderingContext | WebGL2RenderingContext;
  /** WebAssembly URL or bytes. Defaults to the bundled Yoga reactor. */
  layout?: string | ArrayBuffer | Uint8Array;
  /** First face is the default. Omit to use bundled Barlow Condensed. */
  fonts?: readonly FontSource[];
  assets?: ImageAssets | AssetResolver;
  theme?: Partial<UITheme>;
  /**
   * Draw whenever something changed, or every frame when sharing `context`. Defaults to true. Set false and call
   * frame() from the game's loop. After a change the root cannot see, call `frames.request()`.
   */
  autoStart?: boolean;
  /** Collect runtime stage timings and counts. Default: false. Adds measurement overhead. */
  profile?: boolean;
  observer?: import('./runtime/observer.ts').FrameObserver;
  /** Resize backing canvas to CSS dimensions. Defaults to false for a supplied context. */
  manageCanvasSize?: boolean;
  /** Device-pixel ratio cap when managing canvas size. Default: 2. */
  maxDpr?: number;
  /** Optional positive integer pixel limit on the longer managed canvas edge, bounded by the device. */
  maxBackingDimension?: number;
  /** Clear before drawing. Omit for transparent overlay or shared-context rendering. */
  clearColor?: string;
  /** Existing overlay aligned with the canvas. Otherwise created inside its parent. */
  accessibilityContainer?: HTMLElement;
  /** Positive text measurement multiplier. Default: 1. */
  textScale?: number;
  /** Defaults to the browser's prefers-reduced-motion setting. */
  reducedMotion?: boolean;
  /** Application timing preset. A false reducedMotion here still respects host reduction. */
  motion?: PlatformMotion;
  /** Soft cache budget in bytes. Currently visible textures may exceed it. */
  textureBudgetBytes?: number;
  /** Abort initialization; after initialization, abort destroys this root. */
  signal?: AbortSignal;
  resourceLimits?: Partial<ResourceLimits>;
  onContextLost?: () => void;
  onContextRestored?: () => void;
  onError?: (error: unknown) => void;
  /** Opt-in missing-glyph diagnostics, queued after layout. At most 1024 unique codepoint/chain reports per root. */
  onFontDiagnostic?: (diagnostic: FontDiagnostic) => void;
}

// Ownership lives on the associated DOM surface, including across bundled copies.
const ownerKey = Symbol.for('ludic-canvas.root');
const parentKey = Symbol.for('ludic-canvas.parent-position');
type OwnedCanvas = HTMLCanvasElement & { [ownerKey]?: object };
type OwnedParent = HTMLElement & { [parentKey]?: { count: number; original: string } };
function positive(value: number, name: string) {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive finite number`);
}
function positionParent(parent: OwnedParent): () => void {
  let state = parent[parentKey];
  if (state) state.count++;
  else if (getComputedStyle(parent).position === 'static') {
    state = parent[parentKey] = { count: 1, original: parent.style.position };
    parent.style.position = 'relative';
  }
  if (!state) return () => {};
  return () => {
    if (--state.count === 0) {
      if (parent.style.position === 'relative') parent.style.position = state.original;
      delete parent[parentKey];
    }
  };
}

/** Create a React → Yoga WebAssembly → GPU interface on a browser canvas. */
export async function createUI(options: UIOptions): Promise<UIRoot> {
  const canvas = options.canvas as OwnedCanvas;
  if (canvas[ownerKey]) throw new Error('This canvas already has a UI root');
  throwIfAborted(options.signal);
  positive(options.maxDpr ?? 2, 'maxDpr');
  const managed = options.manageCanvasSize ?? !options.context;
  const cap = options.maxBackingDimension;
  if (cap !== undefined && (!Number.isSafeInteger(cap) || cap < 1))
    throw new Error('maxBackingDimension must be a positive integer');
  positive(options.textScale ?? 1, 'textScale');
  positive(options.textureBudgetBytes ?? 64 * 1024 * 1024, 'textureBudgetBytes');
  positive(options.nativeScrollBudgetBytes ?? NATIVE_SCROLL_BUDGET, 'nativeScrollBudgetBytes');
  if (!['auto', 'canvas', 'native'].includes(options.scrollMode ?? 'auto')) throw new Error('Unknown scrollMode');
  const limits = { ...defaultResourceLimits, ...options.resourceLimits };
  for (const [name, value] of Object.entries(limits)) {
    positive(value, `resourceLimits.${name}`);
    if (!Number.isSafeInteger(value)) throw new Error(`resourceLimits.${name} must be an integer`);
  }
  if (options.compositor && options.context)
    throw new Error('The compositor draws in a worker, so it cannot use a supplied WebGL context');
  if (options.compositor && options.scrollMode === 'native')
    throw new Error('The compositor requires canvas scroll presentation');
  const sources = options.fonts ?? [
    { name: 'default', atlas: defaultAssets.fontAtlas, metrics: defaultAssets.fontMetrics },
  ];
  if (!sources.length || sources.length > 4) throw new Error('Provide between one and four font atlases');
  if (new Set(sources.map((font) => font.name)).size !== sources.length || sources.some((font) => !font.name))
    throw new Error('Font names must be nonempty and unique');
  const owner = {};
  canvas[ownerKey] = owner;
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  const report = (error: unknown) => {
    try {
      (options.onError ?? ((error: unknown) => console.error('[ludic-canvas]', error)))(error);
    } catch (callbackError) {
      console.error('[ludic-canvas] onError failed', callbackError);
    }
  };
  const notify = (callback: (() => void) | undefined) => {
    try {
      callback?.();
    } catch (error) {
      report(error);
    }
  };
  const fonts = new FontBook(
    options.onFontDiagnostic
      ? (diagnostic) => {
          queueMicrotask(() => {
            if (destroyed) return;
            try {
              options.onFontDiagnostic?.(diagnostic);
            } catch (error) {
              report(error);
            }
          });
        }
      : undefined,
  );
  const uploader = new CurrentTextures();
  const loaded: { name: string; metrics: AtlasJson; blob: Blob }[] = [];
  let layout: YogaLayout | undefined,
    batch: RenderContext | undefined,
    compositor: CompositorSurface | undefined,
    textures: TextureStore | undefined,
    runtime: UiRuntime | undefined;
  let ownedA11y: HTMLElement | undefined;
  let restoreParent = () => {};
  let restoreCanvasParent = () => {};
  let gl: WebGLRenderingContext | undefined;
  let limit: number | undefined;
  const negotiate = () => {
    if (managed && cap !== undefined) limit = backingLimit(cap, uploader.maxSize(), gl);
  };
  let destroyed = false,
    lost = false,
    generation = 0,
    liveImages = 0,
    raf = 0,
    unsubscribe: (() => void) | undefined,
    running = false,
    last = 0,
    resting = false;
  const originalTabIndex = canvas.getAttribute('tabindex');
  const originalTouchAction = canvas.style.touchAction,
    originalCursor = canvas.style.cursor;
  const cleanup = () => {
    if (destroyed) return;
    destroyed = true;
    generation++;
    running = false;
    cancelAnimationFrame(raf);
    lifetime.abort();
    options.signal?.removeEventListener('abort', abort);
    try {
      runtime?.destroy();
    } finally {
      if (!runtime) layout?.dispose();
      textures?.dispose();
      for (const font of fonts.all()) uploader.release(font.texture.handle);
      batch?.dispose();
      compositor?.close();
      ownedA11y?.remove();
      restoreParent();
      restoreCanvasParent();
      if (originalTabIndex === null) canvas.removeAttribute('tabindex');
      else canvas.setAttribute('tabindex', originalTabIndex);
      canvas.style.touchAction = originalTouchAction;
      canvas.style.cursor = originalCursor;
      if (canvas[ownerKey] === owner) delete canvas[ownerKey];
    }
  };
  const abort = () => cleanup();
  options.signal?.addEventListener('abort', abort, { once: true });
  const uploadFonts = async () => {
    const created: Font[] = [];
    try {
      for (const [index, source] of loaded.entries()) {
        const bitmap = await createImageBitmap(source.blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
        try {
          throwIfAborted(signal);
          if (gl?.isContextLost()) throw new Error('WebGL context lost while loading fonts');
          if (!gl && lost && !runtime) throw new Error('Graphics device lost while loading fonts');
          const texture = uploader.upload(bitmap, { premultiply: false, maxSize: limits.maxTextureSize });
          try {
            created.push(new Font(source.name, index, source.metrics, texture));
          } catch (error) {
            uploader.release(texture.handle);
            throw error;
          }
        } finally {
          bitmap.close();
        }
      }
      return created;
    } catch (error) {
      for (const font of created) uploader.release(font.texture.handle);
      throw error;
    }
  };
  try {
    const clear = options.clearColor === undefined ? undefined : parseColor(options.clearColor);
    const skipped: string[] = [];
    const features: string[] = [];
    let gpuBatch: GpuBatch | undefined;
    const drawer = (fonts: Font[]): RenderContext => {
      if (compositor) return compositor.createRenderer();
      const next = gpuBatch ?? new UiBatch(present(gl, 'WebGL context'), !options.context);
      next.setFonts(fonts);
      return next;
    };
    const contextLost = () => {
      lost = true;
      generation++;
      runtime?.input.setEnabled(false);
      textures?.invalidate();
      notify(options.onContextLost);
    };
    const contextRestored = () => {
      if (!runtime || destroyed) return;
      const attempt = ++generation;
      (async () => {
        const replacement = await uploadFonts();
        if (destroyed || attempt !== generation) {
          for (const font of replacement) uploader.release(font.texture.handle);
          return;
        }
        let next: RenderContext;
        try {
          negotiate();
          next = drawer(replacement);
        } catch (error) {
          for (const font of replacement) uploader.release(font.texture.handle);
          throw error;
        }
        if (batch !== next) batch?.dispose();
        for (const font of fonts.all()) uploader.release(font.texture.handle);
        for (const font of replacement) fonts.replace(font);
        batch = next;
        lost = false;
        last = 0;
        runtime.frames.request();
        notify(options.onContextRestored);
      })().catch((error) => {
        if (!destroyed) report(error);
      });
    };
    /** Chooses what draws on the page, and sets it up as far as it goes without fonts. */
    const preparePage = async () => {
      const preferGPU =
        options.renderer === 'auto' && options.scrollMode === 'canvas' && !options.context && !!navigator.gpu;
      if (options.renderer === 'auto' && !preferGPU)
        skipped.push(
          options.context
            ? 'webgpu:supplied-context'
            : options.scrollMode !== 'canvas'
              ? 'webgpu:scroll-mode'
              : 'webgpu:no-api',
        );
      if (options.renderer === 'webgpu' || preferGPU) {
        if (options.context) throw new Error('WebGPU cannot share a WebGL context');
        if (options.scrollMode === 'native') throw new Error('WebGPU requires canvas scroll presentation');
        const { createWebGPU } = await import('./gfx/webgpu/device.ts');
        const gpu = await createWebGPU(
          canvas,
          signal,
          report,
          () => {
            lost = true;
            runtime?.input.setEnabled(false);
            textures?.invalidate();
            notify(options.onContextLost);
          },
          preferGPU ? (reason) => skipped.push(reason) : undefined,
        );
        if (signal.aborted) {
          gpu?.batch.dispose();
          throwIfAborted(signal);
        }
        if (gpu) {
          if (gpu.half) features.push('shader-f16');
          uploader.current = gpu.uploader;
          if (clear) gpu.batch.clearColor = clear;
          // Owned from here on, so that whatever fails before it has fonts gives the device back.
          batch?.dispose();
          batch = gpuBatch = gpu.batch;
        }
      }
      if (!gpuBatch) {
        if (options.renderer === 'webgpu') throw new Error('WebGPU unavailable');
        gl = acquireWebGL(canvas, options.renderer, options.context);
        if (options.renderer === 'auto' && !isWebGL2(gl))
          skipped.push(options.context ? 'webgl2:supplied-context' : 'webgl2:no-context');
        if (isWebGL2(gl)) features.push('vertex-arrays', 'instancing');
        else {
          if (gl.getExtension('OES_vertex_array_object')) features.push('vertex-arrays');
          if (gl.getExtension('ANGLE_instanced_arrays')) features.push('instancing');
        }
        uploader.current = webGLTextures(gl);
        canvas.addEventListener(
          'webglcontextlost',
          (event) => {
            event.preventDefault();
            contextLost();
          },
          { signal },
        );
        canvas.addEventListener('webglcontextrestored', () => contextRestored(), { signal });
      }
    };
    /** Draws in a worker if one can, and otherwise notes why not. */
    const openCompositor = async () => {
      const { software = false, module = defaultAssets.compositor } =
        typeof options.compositor === 'object' ? options.compositor : {};
      const [{ CompositorSurface }, { CompositorUnsupported }] = await Promise.all([
        import('./browser/compositor/surface.ts'),
        import('./browser/compositor/link.ts'),
      ]);
      throwIfAborted(signal);
      try {
        compositor = await CompositorSurface.open(
          canvas,
          { module, software, signal, background: clear },
          {
            lost: contextLost,
            restored: () => {
              // What arrived in between was uploaded to nothing.
              textures?.invalidate();
              contextRestored();
            },
            failed: replaceCompositor,
          },
        );
        uploader.current = compositor.uploader;
      } catch (error) {
        if (!(error instanceof CompositorUnsupported)) throw error;
        skipped.push(`compositor:${error.reason}`);
      }
    };
    let failures = 0;
    const replaceCompositor = (error: Error, reason: string) => {
      const broken = compositor;
      compositor = undefined;
      contextLost();
      report(error);
      // Motion goes on from where it was, sampled by the page.
      broken?.reset();
      broken?.settle((event) => runtime?.transitions?.event(event));
      broken?.close();
      failures++;
      (async () => {
        if (failures < 2) await openCompositor();
        else skipped.push(`compositor:${reason}`);
        if (destroyed) return;
        if (!compositor) {
          await preparePage();
          if (runtime) {
            runtime.ctx.hostPlacesLayers = false;
            runtime.transitions = undefined;
            runtime.ctx.hostedScrolls = undefined;
          }
        }
        textures?.invalidate();
        contextRestored();
      })().catch((error) => {
        if (!destroyed) report(error);
      });
    };
    if (options.compositor) {
      const parent = canvas.parentElement;
      if (!parent) throw new Error('Attach the canvas before it is given a compositor');
      restoreCanvasParent = positionParent(parent);
      await openCompositor();
    }
    if (!compositor) await preparePage();
    layout = await YogaLayout.load(options.layout ?? defaultAssets.layout, { signal, maxBytes: limits.maxBytes });
    for (const source of sources) {
      const metrics = validateFontMetrics(
        structuredClone(
          typeof source.metrics === 'string'
            ? await loadFontJson(source.metrics, { signal, maxBytes: limits.maxBytes })
            : source.metrics,
        ),
      );
      const fontBytes =
        loaded.reduce((sum, source) => sum + source.metrics.atlas.width * source.metrics.atlas.height * 4, 0) +
        metrics.atlas.width * metrics.atlas.height * 4;
      if (fontBytes > limits.maxFontBytes) throw new Error('Font atlases exceed resourceLimits.maxFontBytes');
      const bytes = await fetchBytes(source.atlas, { signal, maxBytes: limits.maxBytes, label: 'Font atlas' });
      loaded.push({ name: source.name, metrics, blob: new Blob([bytes]) });
    }
    for (const font of await uploadFonts()) fonts.add(font);
    throwIfAborted(signal);
    let a11y = options.accessibilityContainer;
    if (!a11y) {
      const parent = canvas.parentElement;
      if (!parent) throw new Error('Attach the canvas or supply an accessibilityContainer');
      restoreParent = positionParent(parent);
      a11y = ownedA11y = document.createElement('div');
      a11y.dataset.ludicCanvas = 'accessibility';
      a11y.style.cssText = 'position:absolute;pointer-events:none;overflow:hidden';
      parent.appendChild(a11y);
    }
    if (originalTabIndex === null) canvas.tabIndex = 0;
    canvas.style.touchAction = 'none';
    textures = new TextureStore(
      uploader,
      createAssetResolver(options.assets),
      options.textureBudgetBytes,
      report,
      limits,
    );
    negotiate();
    batch = drawer(fonts.all());
    const drawing = gl;
    const nativeScrolling =
      drawing &&
      new NativeScrollManager(canvas, a11y, drawing, {
        edge: options.nativeElasticScroll ? () => !!runtime && !runtime.reducedMotion : undefined,
        mode: options.scrollMode ?? 'canvas',
        budget: options.nativeScrollBudgetBytes ?? NATIVE_SCROLL_BUDGET,
        ownedContext: !options.context,
        clear: () => {
          drawing.clearColor(...(clear ?? ([0, 0, 0, 0] as const)));
          drawing.clear(drawing.COLOR_BUFFER_BIT);
        },
      });
    const textSelection = selectionStyle(
      options.textSelection,
      canvas.ownerDocument.defaultView?.navigator ?? navigator,
    );
    let selection: UIRoot['selection'];
    const keyboard = new KeyboardInset(canvas);
    let revealFrame = 0;
    signal.addEventListener(
      'abort',
      () => {
        cancelAnimationFrame(revealFrame);
        keyboard.destroy();
      },
      { once: true },
    );
    runtime = new UiRuntime({
      layout,
      fonts,
      onError: report,
      ...(options.observer ? { observer: options.observer } : {}),
      input: (painter, commit) => {
        const input = new InputSystem(
          canvas,
          a11y,
          painter,
          commit,
          nativeScrolling,
          textSelection,
          options.compositor ? () => compositor?.presentedTransforms(painter.visible) : undefined,
        );
        selection = input.selection;
        if (options.elasticScroll !== undefined) input.elasticWheel = options.elasticScroll;
        input.keyboardTop = keyboard.top;
        keyboard.subscribe(() => {
          cancelAnimationFrame(revealFrame);
          if (keyboard.get()) revealFrame = requestAnimationFrame(() => input.revealFocused());
        });
        return input;
      },
      presentation: nativeScrolling,
      scheduler: {
        now: () => performance.now(),
        requestFrame: (callback) => requestAnimationFrame(callback),
        cancelFrame: (id) => cancelAnimationFrame(id),
        microtask: (callback) => queueMicrotask(callback),
      },
    });
    // A page's lists coast, so these do too.
    runtime.ctx.touchMomentum = true;
    if (compositor) {
      runtime.ctx.hostPlacesLayers = true;
      runtime.transitions = new HostedTransitions();
      runtime.ctx.hostedScrolls = new HostedScrolls();
    }
    const { frames } = runtime;
    Object.assign(runtime.theme, options.theme);
    if (textSelection) runtime.selectionColor = textSelection.color;
    runtime.setTextScale(options.textScale ?? 1);
    const preferences = runtime.preferences;
    preferences.override = options.reducedMotion;
    if (options.motion) preferences.setMotion(options.motion);
    if (options.reducedMotion === undefined) {
      const media = window.matchMedia('(prefers-reduced-motion: reduce)');
      const update = () => {
        preferences.browserReduced = media.matches;
        frames.request();
      };
      update();
      media.addEventListener('change', update, { signal: lifetime.signal });
    }
    runtime.input.onActivity = textures.onChange = frames.request;
    watchSurface(canvas, a11y, frames.request, signal);
    const ui = runtime,
      cache = textures;
    const settled = (event: LayerAnimationEvent) => ui.transitions?.event(event);
    const ensureAlive = () => {
      if (destroyed) throw new Error('UI has been destroyed');
    };
    const backing = ({ width, height }: DOMRect) =>
      managed
        ? managedBacking(width, height, Math.min(options.maxDpr ?? 2, window.devicePixelRatio || 1), limit)
        : {
            width: canvas.width,
            height: canvas.height,
            dpr: width > 0 ? canvas.width / width : 1,
            layoutScale: undefined,
          };
    const root: UIRoot = {
      get rendererInfo() {
        const backend =
          compositor || !(gl || gpuBatch) ? 'compositor' : !gl ? 'webgpu' : isWebGL2(gl) ? 'webgl2' : 'webgl1';
        return { backend, features: [...features], skipped: [...skipped] } as const;
      },
      tooltips: ui.input.tooltips ?? noTooltips,
      selection,
      keyboard: { inset: keyboard.get, subscribe: keyboard.subscribe },
      frames: { needed: frames.needed, request: frames.request, subscribe: frames.subscribe },
      render(element) {
        ensureAlive();
        ui.render(createElement(UIRootContext.Provider, { value: root }, element));
      },
      frame(now = performance.now()) {
        ensureAlive();
        const context = gl;
        const rect = canvas.getBoundingClientRect();
        keyboard.update(rect);
        const { width, height, dpr, layoutScale } = backing(rect);
        if (managed) {
          // Shrink before growing to avoid a temporary square allocation when rotating a narrow canvas.
          if (canvas.height > height) canvas.height = height;
          if (canvas.width !== width) canvas.width = width;
          if (canvas.height !== height) canvas.height = height;
        }
        const suspended =
          lost || Boolean(context?.isContextLost()) || rect.width <= 0 || rect.height <= 0 || width <= 0 || height <= 0;
        ui.input.setEnabled(!suspended);
        if (ownedA11y) {
          // Later DOM order places native tiles and editors above their canvas
          // at the same stacking level, including changes made by host CSS.
          ownedA11y.style.zIndex = getComputedStyle(canvas).zIndex;
          ownedA11y.style.left = `${canvas.offsetLeft}px`;
          ownedA11y.style.top = `${canvas.offsetTop}px`;
          ownedA11y.style.width = `${rect.width}px`;
          ownedA11y.style.height = `${rect.height}px`;
        }
        compositor?.place();
        const info = {
          width,
          height,
          dpr,
          cssWidth: rect.width,
          cssHeight: rect.height,
          drawCalls: 0,
          contextLost: lost || Boolean(context?.isContextLost()),
          textureBytes: cache.bytes,
        };
        if (suspended) {
          last = 0;
          frames.suspend();
          return info;
        }
        if (context) {
          context.bindFramebuffer(context.FRAMEBUFFER, null);
          if (options.context && isWebGL2(context)) {
            context.disable(context.RASTERIZER_DISCARD);
            context.drawBuffers([context.BACK]);
            // A bound engine sampler overrides atlas filtering and mipmap completeness.
            for (let unit = 0; unit <= fonts.all().length; unit++) context.bindSampler(unit, null);
          }
          context.viewport(0, 0, width, height);
          context.disable(context.DEPTH_TEST);
          context.disable(context.CULL_FACE);
          context.disable(context.STENCIL_TEST);
          context.disable(context.SCISSOR_TEST);
          context.colorMask(true, true, true, true);
          if (clear) {
            context.clearColor(...clear);
            context.clear(context.COLOR_BUFFER_BIT);
          } else if (!options.context) {
            context.clearColor(0, 0, 0, 0);
            context.clear(context.COLOR_BUFFER_BIT);
          }
        }
        cache.tick();
        // Nothing moved while no frame was needed, so motion starting now has not waited that long.
        const longest = resting ? 1 / 60 : 0.1;
        const dt = last ? Math.max(0, Math.min(longest, (now - last) / 1000)) : 1 / 60;
        last = now;
        frames.begin();
        const renderer = present(batch, 'renderer');
        let profile;
        try {
          compositor?.settle(settled);
          profile = ui.frame(
            renderer,
            cache,
            fonts,
            { width, height, dpr, layoutScale, cssWidth: rect.width, cssHeight: rect.height },
            now,
            dt,
            options.profile,
          );
          // A layer that disappeared with this picture has stopped.
          compositor?.settle(settled);
          resting = !ui.moving && !compositor?.moving;
        } catch (error) {
          // Drawing the same thing again would fail again. Wait for a change.
          frames.suspend();
          throw error;
        }
        frames.end(!resting);
        return {
          ...info,
          drawCalls: renderer.drawCalls + (nativeScrolling?.info.drawCalls ?? 0),
          textureBytes: cache.bytes,
          nativeScroll: nativeScrolling && { ...nativeScrolling.info },
          ...(profile ? { profile } : {}),
        };
      },
      start() {
        ensureAlive();
        if (running) return;
        running = true;
        last = 0;
        // An engine that shares its context draws over the interface each frame, so that one is always drawn again.
        const always = Boolean(options.context);
        // Elements over the canvas have to follow it, even when the picture stays the same.
        const overlaid = () => Boolean(compositor || nativeScrolling || ui.input.editing);
        let wanted = false;
        let placement = '';
        const wait = () => {
          raf ||= requestAnimationFrame(tick);
        };
        const schedule = () => {
          wanted = true;
          wait();
        };
        const tick = (now: number) => {
          raf = 0;
          if (!running || destroyed) return;
          const placed = overlaid() ? surfacePlacement(canvas) : '';
          const draw = wanted || placed !== placement;
          wanted = false;
          placement = placed;
          try {
            if (draw) root.frame(now);
          } catch (error) {
            root.stop();
            report(error);
            return;
          }
          if (always) schedule();
          else if (overlaid()) wait();
        };
        schedule();
        unsubscribe = frames.subscribe(schedule);
      },
      stop() {
        running = false;
        unsubscribe?.();
        unsubscribe = undefined;
        cancelAnimationFrame(raf);
        raf = 0;
        last = 0;
      },
      destroy: cleanup,
      get deviceScale() {
        ensureAlive();
        return backing(canvas.getBoundingClientRect()).dpr;
      },
      setTextScale(scale) {
        ensureAlive();
        positive(scale, 'textScale');
        ui.setTextScale(scale);
      },
      setReducedMotion(enabled) {
        ensureAlive();
        preferences.override = enabled;
        frames.request();
      },
      setMotion(motion) {
        ensureAlive();
        preferences.setMotion(motion);
        frames.request();
      },
      setTheme(theme) {
        ensureAlive();
        Object.assign(ui.theme, theme);
        frames.request();
      },
      preloadImages(ids) {
        ensureAlive();
        return cache.preload(ids);
      },
      invalidateImages(ids) {
        ensureAlive();
        cache.invalidate(ids);
      },
      scrollDiagnostics() {
        ensureAlive();
        return nativeScrolling?.diagnostics() ?? webGPUScrollDiagnostics(ui.paintedNodes);
      },
      createLiveImage(source) {
        ensureAlive();
        const id = `ludic-live:${++liveImages}`;
        cache.setLive(id, source);
        let disposed = false;
        return {
          id,
          update() {
            if (disposed || destroyed) return;
            // The canvas repaints every frame; native scroll tiles watch the image's version.
            cache.touchLive(id);
          },
          dispose() {
            if (disposed) return;
            disposed = true;
            if (!destroyed) {
              cache.deleteLive(id);
              ui.ctx.invalidate();
            }
          },
        };
      },
      focus(id) {
        ensureAlive();
        return ui.input.focus(id);
      },
      navigate(direction) {
        ensureAlive();
        return ui.input.navigate(direction);
      },
      inspectReactCaches() {
        ensureAlive();
        return ui.inspectReactCaches();
      },
      activateFocused() {
        ensureAlive();
        return ui.input.activateFocused();
      },
      isPointerOverUI(point) {
        return !destroyed && ui.input.isPointerOverUI(point);
      },
      measureText(text, style) {
        ensureAlive();
        return measureText(ui.ctx, text, style);
      },
      inspect() {
        ensureAlive();
        return ui.dump();
      },
    };
    if (options.autoStart !== false) root.start();
    return root;
  } catch (error) {
    cleanup();
    throw error;
  }
}
