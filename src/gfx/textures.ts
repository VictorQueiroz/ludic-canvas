// Root-owned asynchronous image loading, bounded fetches and a soft GPU LRU.
import { present } from '../present.ts';
import type { AssetResolver } from '../assets.ts';
import { defaultResourceLimits, fetchBytes, LoadQueue, throwIfAborted, type ResourceLimits } from '../resources.ts';
import { createTexture, type GL } from './gl.ts';
import type { TextureResource } from '../platform/contracts.ts';

type Texture = TextureResource & { logicalWidth?: number; logicalHeight?: number };
export interface TextureUploader {
  maxSize(): number;
  upload(
    source: LiveImageSource | ImageBitmap,
    options: { premultiply: boolean; maxSize: number; into?: unknown },
  ): Texture;
  release(handle: unknown): void;
}

export function webGLTextures(gl: GL): TextureUploader {
  return {
    maxSize: () => gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    upload: (source, options) =>
      createTexture(gl, source, { ...options, into: options.into as WebGLTexture | undefined }),
    release: (handle) => gl.deleteTexture(handle as WebGLTexture),
  };
}

/** Uploads to one renderer after another. What belongs to an earlier one is released there. */
export class CurrentTextures implements TextureUploader {
  current: TextureUploader | undefined;
  readonly #owners = new WeakMap<object, TextureUploader>();
  maxSize() {
    return this.#renderer().maxSize();
  }
  upload(source: LiveImageSource | ImageBitmap, { into, ...options }: Parameters<TextureUploader['upload']>[1]) {
    const renderer = this.#renderer();
    const texture = renderer.upload(source, this.#owner(into) === renderer ? { ...options, into } : options);
    if (typeof texture.handle === 'object' && texture.handle) this.#owners.set(texture.handle, renderer);
    return texture;
  }
  release(handle: unknown) {
    this.#owner(handle)?.release(handle);
  }
  #renderer() {
    return present(this.current, 'texture uploader');
  }
  #owner(handle: unknown) {
    return typeof handle === 'object' && handle ? this.#owners.get(handle) : undefined;
  }
}

interface Slot {
  id: string;
  key: string;
  texture?: Texture;
  ready: Promise<void>;
  lastUsed: number;
  pins: number;
  abort: AbortController;
}

/** A canvas the application draws into, shown under its id and uploaded synchronously when marked changed. */
export type LiveImageSource = HTMLCanvasElement | OffscreenCanvas;
interface LiveSlot {
  source: LiveImageSource;
  texture?: Texture;
  dirty: boolean;
  /** Counts changes, so presentations that cache painted pixels know to repaint. */
  version: number;
}

export class TextureStore {
  readonly #slots = new Map<string, Slot>();
  readonly #live = new Map<string, LiveSlot>();
  readonly #queue: LoadQueue;
  #frame = 0;
  #disposed = false;
  // Different SVG sizes arrive independently. Keep one generation per resident asset.
  readonly #resident = new Map<string, { count: number; version: number }>();
  #generation = 0;
  #bytes = 0;
  #maxTextureSize: number | undefined;
  #onChange: () => void = () => {};
  readonly #uploader: TextureUploader;
  readonly resolve: AssetResolver;
  readonly budget: number;
  readonly onError: (error: unknown) => void;
  readonly limits: Readonly<ResourceLimits>;
  constructor(
    gl: GL | TextureUploader,
    resolve: AssetResolver,
    budget = 64 * 1024 * 1024,
    onError: (error: unknown) => void = console.error,
    limits: Readonly<ResourceLimits> = defaultResourceLimits,
  ) {
    this.#uploader = 'upload' in gl ? gl : webGLTextures(gl);
    this.resolve = resolve;
    this.budget = budget;
    this.onError = onError;
    this.limits = limits;
    this.#queue = new LoadQueue(limits.maxConcurrentLoads);
  }

  /** What get() returns has changed: an image arrived, was redrawn or was dropped. */
  set onChange(fn: () => void) {
    this.#onChange = fn;
  }
  get bytes() {
    return this.#bytes;
  }
  tick() {
    this.#frame++;
    this.#evict();
  }

  #slot(id: string, pixelWidth = 0, pixelHeight = 0): Slot | undefined {
    if (this.#disposed || /^ludic-live:[1-9][0-9]*$/.test(id)) return undefined;
    const entry = this.resolve(id);
    if (!entry) return undefined;
    const vector = entry.kind === 'vector';
    // Context capabilities are immutable until loss/restoration. Full invalidation
    // releases this value along with the old context's image slots.
    const limit = vector
      ? (this.#maxTextureSize ??= Math.min(this.limits.maxTextureSize, this.#uploader.maxSize()))
      : 0;
    const q = (value: number) => Math.min(limit, Math.max(64, Math.ceil(value / 128) * 128));
    const width = vector ? q(pixelWidth || entry.width || 256) : 0;
    const height = vector ? q(pixelHeight || entry.height || 256) : 0;
    if (!Number.isFinite(width) || !Number.isFinite(height)) throw new Error(`Invalid vector size: ${id}`);
    const key = JSON.stringify([id, vector, width, height]);
    let slot = this.#slots.get(key);
    if (!slot) {
      if (this.#slots.size >= 2048) {
        for (const candidate of this.#slots.values())
          if (!candidate.pins && candidate.lastUsed < this.#frame - 2) {
            this.#remove(candidate);
            break;
          }
        if (this.#slots.size >= 2048)
          throw new Error('Image cache has reached its 2048-entry limit; invalidate unused assets');
      }
      const abort = new AbortController();
      slot = { id, key, lastUsed: this.#frame, pins: 0, abort, ready: Promise.resolve() };
      const target = slot;
      this.#slots.set(key, target);
      target.ready = this.#queue
        .run(
          () =>
            vector
              ? this.#loadVector(entry.url, width, height, abort.signal)
              : this.#loadRaster(entry.url, abort.signal),
          abort.signal,
        )
        .then((texture) => {
          if (this.#disposed || abort.signal.aborted || this.#slots.get(key) !== target) {
            this.#uploader.release(texture.handle);
            throw abort.signal.reason ?? new DOMException('Aborted', 'AbortError');
          }
          target.texture = texture;
          const count = (this.#resident.get(id)?.count ?? 0) + 1;
          this.#resident.set(id, { count, version: ++this.#generation });
          this.#bytes += texture.bytes;
          this.#evict();
          this.#onChange();
        })
        .catch((error) => {
          if (!this.#disposed && !abort.signal.aborted) this.onError(error);
          throw error;
        });
      // Preloads await `ready`. A frame that only asked for the image has nothing
      // to await, and the handler above has already reported the failure.
      target.ready.catch(() => {});
    }
    this.#touch(slot);
    return slot;
  }

  /**
   * Show an application-drawn canvas as `id` (replacing any earlier source). Unlike URL images it never loads
   * asynchronously: the first paint uploads it, and after `touchLive` the next paint re-uploads it in place.
   */
  setLive(id: string, source: LiveImageSource) {
    if (this.#disposed) throw new Error('UI has been destroyed');
    const slot = this.#live.get(id);
    if (slot) {
      slot.source = source;
      slot.dirty = true;
      slot.version++;
    } else this.#live.set(id, { source, dirty: true, version: 1 });
    this.#onChange();
  }
  /** Mark a live image's pixels changed. */
  touchLive(id: string) {
    const slot = this.#live.get(id);
    if (slot) {
      slot.dirty = true;
      slot.version++;
      this.#onChange();
    }
  }
  /** Moves when what get(id) shows changes: a live image's redraw, or a loaded image becoming resident. */
  version(id: string) {
    const live = this.#live.get(id);
    if (live) return live.version;
    return this.#resident.get(id)?.version ?? 0;
  }
  /** Stop showing a live image and free its texture. */
  deleteLive(id: string) {
    const slot = this.#live.get(id);
    if (!slot) return;
    this.#releaseLive(slot);
    this.#live.delete(id);
    this.#onChange();
  }
  #uploadLive(slot: LiveSlot) {
    if (!slot.dirty) return slot.texture;
    slot.dirty = false;
    try {
      const previous = slot.texture;
      const texture = this.#uploader.upload(slot.source, {
        premultiply: true,
        maxSize: this.limits.maxTextureSize,
        ...(previous ? { into: previous.handle } : {}),
      });
      this.#bytes += texture.bytes - (previous?.bytes ?? 0);
      slot.texture = texture;
    } catch (error) {
      this.onError(error);
    }
    return slot.texture;
  }
  #releaseLive(slot: LiveSlot) {
    if (slot.texture) {
      this.#uploader.release(slot.texture.handle);
      this.#bytes -= slot.texture.bytes;
      slot.texture = undefined;
    }
    slot.dirty = true;
  }

  get(id: string, pixelWidth = 0, pixelHeight = 0): Texture | undefined {
    const live = this.#live.get(id);
    if (live) return this.#disposed ? undefined : this.#uploadLive(live);
    return this.#slot(id, pixelWidth, pixelHeight)?.texture;
  }

  async preload(ids: readonly string[]): Promise<void> {
    if (this.#disposed) throw new Error('UI has been destroyed');
    const pinned: Slot[] = [];
    try {
      for (const id of ids) {
        const slot = this.#slot(id);
        if (!slot) throw new Error(`Unknown image asset: ${id}`);
        slot.pins++;
        pinned.push(slot);
      }
      await Promise.all(pinned.map((slot) => slot.ready));
      for (const slot of pinned) this.#touch(slot);
    } finally {
      for (const slot of pinned) slot.pins--;
    }
  }

  /** Drop cached failures or outdated images. Next paint/preload retries them. */
  invalidate(ids?: readonly string[]) {
    if (!ids) this.#maxTextureSize = undefined;
    const selected = ids ? new Set(ids) : undefined;
    // Live images keep their source: the next paint uploads them again (context restoration included).
    for (const [id, slot] of this.#live) {
      if (selected && !selected.has(id)) continue;
      this.#releaseLive(slot);
      slot.version++;
    }
    for (const slot of this.#slots.values()) if (!selected || selected.has(slot.id)) this.#remove(slot);
    this.#onChange();
  }

  async #loadRaster(url: string, signal: AbortSignal): Promise<Texture> {
    const bytes = await fetchBytes(url, { signal, maxBytes: this.limits.maxBytes, label: 'Image' });
    // ImageBitmap ignores WebGL's unpack-premultiply flag. Request actual
    // premultiplied pixels for ONE/ONE_MINUS_SRC_ALPHA blending at decode time.
    const bitmap = await createImageBitmap(new Blob([bytes]), {
      premultiplyAlpha: 'premultiply',
      colorSpaceConversion: 'none',
    });
    try {
      throwIfAborted(signal);
      return this.#uploader.upload(bitmap, { premultiply: true, maxSize: this.limits.maxTextureSize });
    } finally {
      bitmap.close();
    }
  }

  async #loadVector(url: string, width: number, height: number, signal: AbortSignal): Promise<Texture> {
    const bytes = await fetchBytes(url, { signal, maxBytes: this.limits.maxBytes, label: 'Vector image' });
    const blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/svg+xml' }));
    const image = new Image();
    let source: HTMLCanvasElement | undefined;
    let canvas: HTMLCanvasElement | undefined;
    const cancel = () => {
      image.src = '';
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      image.decoding = 'async';
      image.src = blobUrl;
      await image.decode();
      throwIfAborted(signal);
      canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Unable to allocate the SVG rasterization canvas');
      const logicalWidth = image.naturalWidth;
      const logicalHeight = image.naturalHeight;
      if (logicalWidth > 0 && logicalHeight > 0) {
        // SVG drawImage behavior at a mismatched destination aspect differs by
        // browser. First rasterize at its source aspect, then resample pixels.
        // The temporary surface fits inside the existing physical bucket.
        const scale = Math.min(width / logicalWidth, height / logicalHeight);
        source = document.createElement('canvas');
        source.width = Math.max(1, Math.round(logicalWidth * scale));
        source.height = Math.max(1, Math.round(logicalHeight * scale));
        const sourceContext = source.getContext('2d');
        if (!sourceContext) throw new Error('Unable to allocate the SVG source canvas');
        sourceContext.drawImage(image, 0, 0, source.width, source.height);
        context.drawImage(source, 0, 0, width, height);
      } else context.drawImage(image, 0, 0, width, height);
      const texture = this.#uploader.upload(canvas, { premultiply: true, maxSize: this.limits.maxTextureSize });
      // Cache buckets can stretch the raster axes independently. Fit the original
      // SVG aspect, so contain/cover reverse that resampling instead of distorting it.
      if (logicalWidth > 0 && logicalHeight > 0) {
        texture.logicalWidth = logicalWidth;
        texture.logicalHeight = logicalHeight;
      }
      return texture;
    } finally {
      signal.removeEventListener('abort', cancel);
      if (source) source.width = source.height = 0;
      if (canvas) canvas.width = canvas.height = 0;
      image.src = '';
      URL.revokeObjectURL(blobUrl);
    }
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.invalidate();
    this.#live.clear();
  }

  #touch(slot: Slot) {
    slot.lastUsed = this.#frame;
    this.#slots.delete(slot.key);
    this.#slots.set(slot.key, slot);
  }
  #remove(slot: Slot) {
    slot.abort.abort();
    if (slot.texture) {
      const asset = present(this.#resident.get(slot.id), 'resident asset');
      if (--asset.count === 0) this.#resident.delete(slot.id);
      else asset.version = ++this.#generation;
      this.#uploader.release(slot.texture.handle);
      this.#bytes -= slot.texture.bytes;
    }
    this.#slots.delete(slot.key);
  }
  #evict() {
    if (this.#bytes <= this.budget) return;
    for (const slot of this.#slots.values()) {
      if (this.#bytes <= this.budget * 0.8) break;
      if (!slot.texture || slot.pins) continue;
      if (slot.lastUsed >= this.#frame - 2) break;
      this.#remove(slot);
    }
  }
}
