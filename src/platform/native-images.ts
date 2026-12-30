import type { TextureResource } from './contracts.ts';
import type { PortableImages } from './root.ts';
import { VectorTiles } from './vector-tiles.ts';

export interface ImageBridge {
  loadImage(surface: number, name: string): TextureResource;
  /** Undefined while rasterizing. The host provides a fallback tile for invalid artwork. */
  loadVector?(
    surface: number,
    name: string,
    width: number,
    height: number,
    mask: boolean,
  ): (TextureResource & { cachedBytes: number }) | undefined;
  /** Optional: an image of the application's own pixels, enlarged without blending them. */
  createImage?(surface: number, pixels: Uint8Array, width: number, height: number): TextureResource;
  /** The host destroys it once no frame draws it. */
  releaseImage(surface: number, handle: number): void;
}

export interface NativeAssets {
  /** Bundle-relative raster paths, also used on hosts without vector support. */
  assets?: Readonly<Record<string, string>>;
  /** Host-rasterized artwork keyed by image identifier. */
  vectors?: Readonly<Record<string, { path: string; mask: boolean }>>;
}

let nextPixel = 0;

export function nativeImages(surface: number, bridge: ImageBridge, options: NativeAssets) {
  const images = new Map<string, TextureResource>();
  const pixelImages = new Map<string, TextureResource>();
  const pixelPrefix = '\0pixel:';
  let pixelBytes = 0,
    disposed = false;
  const vectors = new VectorTiles();
  let vectorBytes = 0,
    revision = 0;
  const provider: PortableImages & {
    create(pixels: Uint8Array, width: number, height: number): string;
    release(id: string): void;
  } = {
    get revision() {
      return revision;
    },
    get bytes() {
      return [...images.values()].reduce((sum, image) => sum + image.bytes, vectorBytes + pixelBytes);
    },
    get(id, pixelWidth, pixelHeight) {
      // One that was released draws nothing.
      if (id.startsWith(pixelPrefix)) return pixelImages.get(id);
      const vector =
        options.vectors && Object.prototype.hasOwnProperty.call(options.vectors, id) ? options.vectors[id] : undefined;
      if (vector && bridge.loadVector) {
        // A vector has no size of its own: it draws at the size of the box that asks.
        const width = Math.round(pixelWidth ?? 0);
        const height = Math.round(pixelHeight ?? 0);
        if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return;
        return vectors.get(`${id}:${width}:${height}`, () => {
          const tile = bridge.loadVector!(surface, vector.path, width, height, vector.mask);
          if (tile) vectorBytes = tile.cachedBytes;
          return tile && vector.mask ? { ...tile, mask: true } : tile;
        });
      }
      let image = images.get(id);
      if (!image) {
        const path = options.assets?.[id];
        if (!path) throw new Error(`Unknown bundled image: ${id}`);
        image = bridge.loadImage(surface, path);
        images.set(id, image);
      }
      return image;
    },
    create(pixels, width, height) {
      if (disposed) throw new Error('Root is destroyed');
      if (!bridge.createImage) throw new Error('Host does not support pixel images');
      if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width <= 0 ||
        height <= 0 ||
        !(pixels instanceof Uint8Array) ||
        pixels.length !== width * height * 4
      )
        throw new Error('Invalid RGBA dimensions');
      const image = bridge.createImage(surface, pixels, width, height);
      const id = pixelPrefix + nextPixel++;
      revision++;
      pixelImages.set(id, image);
      pixelBytes += image.bytes;
      return id;
    },
    release(id) {
      const image = pixelImages.get(id);
      if (!image) return;
      revision++;
      pixelImages.delete(id);
      pixelBytes -= image.bytes;
      bridge.releaseImage(surface, Number(image.handle));
    },
    tick() {
      if (vectors.next()) revision++;
    },
    async preload(ids) {
      for (const id of ids) this.get(id);
    },
    invalidate(ids) {
      revision++;
      for (const id of ids ?? images.keys()) {
        const image = images.get(id);
        if (image) bridge.releaseImage(surface, Number(image.handle));
        images.delete(id);
      }
    },
    dispose() {
      disposed = true;
      for (const id of pixelImages.keys()) this.release(id);
      this.invalidate();
    },
  };
  return provider;
}
