// The tiles a host drew vector images into. A tile can retire once a frame is submitted, so each
// paint asks for every size it draws, once. A tile that stayed keeps its resource object, which the
// layer and paint caches compare.
import type { TextureResource } from './contracts.ts';

export class VectorTiles {
  #asked = new Map<string, TextureResource | undefined>();
  #previous = new Map<string, TextureResource | undefined>();
  #pending = false;

  /** The tile for `key`, loaded on the first request since the last paint. */
  get(key: string, load: () => TextureResource | undefined): TextureResource | undefined {
    if (this.#asked.has(key)) return this.#asked.get(key);
    const tile = load();
    if (!tile) this.#pending = true;
    const last = this.#previous.get(key);
    const resource =
      last &&
      tile &&
      last.handle === tile.handle &&
      last.width === tile.width &&
      last.height === tile.height &&
      last.bytes === tile.bytes &&
      last.logicalWidth === tile.logicalWidth &&
      last.logicalHeight === tile.logicalHeight &&
      last.mask === tile.mask
        ? last
        : tile;
    this.#asked.set(key, resource);
    return resource;
  }

  /**
   * Before a frame: the next requests load again. Returns true when a tile asked for was not ready.
   * A frame that painted nothing asked for nothing, and leaves what the last paint had to compare with.
   */
  next(): boolean {
    if (!this.#asked.size) return false;
    [this.#previous, this.#asked] = [this.#asked, this.#previous];
    this.#asked.clear();
    const retry = this.#pending;
    this.#pending = false;
    return retry;
  }
}
