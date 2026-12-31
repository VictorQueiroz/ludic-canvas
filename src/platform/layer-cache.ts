import { present } from '../present.ts';
import { DRAW_COMMAND_STRIDE as stride, DrawOp, textured, patchCode } from './draw-ops.ts';
import type { TextureResource } from './contracts.ts';

export interface LayerRange {
  open: number;
  close: number;
}
interface Layer extends LayerRange {
  reuse: boolean;
  loop?: string;
}
interface Source {
  data: Float32Array;
  resources: readonly TextureResource[];
  layers: Map<number, Layer>;
}
export function checkId(id: number) {
  if (!Number.isInteger(id) || id < 1 || id > 0xffffff) throw new Error('Expected a positive 24-bit layer id');
}

/** Index the full recording, never the compact submission. Child equality is
 * known before comparing the parent, so each command is examined a bounded
 * number of times even for deeply nested layers. */
export class LayerCache {
  #previous?: Source;
  #layers = new Map<number, Layer>();
  #stack: number[] = [];
  open(id: number, at: number) {
    checkId(id);
    if (this.#layers.has(id)) throw new Error('Duplicate layer id');
    this.#stack.push(id);
    this.#layers.set(id, { open: at, close: -1, reuse: false, loop: this.#previous?.layers.get(id)?.loop });
  }
  // Replay inherits the signature; dropping a layer or rejecting a frame clears it.
  startLoop(id: number, signature: string) {
    const layer = present(this.#layers.get(id), 'open layer');
    if (layer.loop === signature) return false;
    layer.loop = signature;
    return true;
  }
  /** `copied` when everything since the layer opened is a copy of the same layer in the last recording. */
  close(data: Float32Array, resources: readonly TextureResource[], at: number, omitIfEmpty = false, copied = false) {
    const id = this.#stack.pop();
    if (id === undefined) throw new Error('No layer is open');
    const layer = present(this.#layers.get(id), 'open layer');
    if (omitIfEmpty) {
      // Scissors are local to the layer and cannot contribute pixels by
      // themselves. Return the position to rewind, including its header.
      let cursor = layer.open + stride;
      while (cursor < at && data[cursor] === DrawOp.Clip) cursor += stride;
      if (cursor === at) {
        this.#layers.delete(id);
        return layer.open;
      }
    }
    layer.close = at;
    layer.reuse = copied || this.#same(id, layer, data, resources);
    return layer.reuse;
  }
  #same(id: number, layer: Layer, data: Float32Array, resources: readonly TextureResource[]) {
    const previous = this.#previous,
      last = previous?.layers.get(id);
    if (!previous || !last || last.close - last.open !== layer.close - layer.open) return false;
    const delta = last.open - layer.open;
    // The layer's own header is placement, while nested headers are content.
    for (let at = layer.open + stride; at < layer.close; at += stride) {
      const op = data[at] ?? 0;
      for (let k = 0; k < stride; k++) {
        const a = data[at + k] ?? 0,
          b = previous.data[at + k + delta] ?? 0;
        if (k === 13 && textured(op)) {
          if (resources[a] !== previous.resources[b]) return false;
        } else if (a !== b) return false;
      }
      if (op === DrawOp.LayerOpen) {
        const child = this.#layers.get(data[at + 1] ?? 0);
        if (!child?.reuse) return false;
        at = child.close;
      }
    }
    return true;
  }

  /** A range may copy whole layers, not half a layer or a translated coordinate space. */
  canReplay(data: Float32Array, start: number, end: number, moving: boolean) {
    let depth = 0;
    for (let i = start; i < end; i += stride) {
      // A patch needs a layer in the destination or within this range.
      // Check before copying any records, including earlier complete layers.
      if (!depth && !this.#stack.length && patchCode(data, i)) return false;
      if (data[i] === DrawOp.LayerOpen) {
        if (moving || this.#layers.has(data[i + 1] ?? 0)) return false;
        depth++;
      } else if (data[i] === DrawOp.LayerClose && --depth < 0) return false;
    }
    return depth === 0;
  }
  /** `scratch` is at least as long as `data` and holds the result until the next recording. */
  submit(data: Float32Array, resources: readonly TextureResource[], scratch: () => Float32Array) {
    if (this.#stack.length) throw new Error('A layer was left open');
    const layers = this.#layers;
    this.#previous = { data, resources, layers };
    this.#layers = new Map();
    let compact: Float32Array | undefined,
      write = 0,
      removed = 0;
    // Layers are in recording order, each before those inside it.
    for (const { open: i, close, reuse } of layers.values()) {
      if (!reuse || i < write) continue;
      compact ??= scratch();
      compact.set(data.subarray(write, i + stride), write - removed);
      compact[i - removed] = DrawOp.LayerReuse;
      removed += close - i;
      write = close + stride;
    }
    if (!compact) return data;
    compact.set(data.subarray(write), write - removed);
    const end = data.length - removed;
    return compact.subarray(0, end);
  }
  clear() {
    this.#stack = [];
    this.#layers.clear();
    this.#previous = undefined;
  }
}
