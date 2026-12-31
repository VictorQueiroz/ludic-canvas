import type { DrawFrame } from '../../platform/commands.ts';
import type { TextureResource } from '../../platform/contracts.ts';
import { RetainedLayerDecoder } from '../../platform/layer-decoder.ts';
import { Draw } from './wire.ts';
import { RangeReader, RangeWriter } from './ranges.ts';

interface Upload {
  texture: TextureResource;
  release(): void;
}
interface Slot extends Upload {
  revision: number;
  token: number;
  bytes: number;
}

// Synchronous owner. Source textures are borrowed; only the uploaded
// replicas belong to this surface. Never evict from inside presentation.
export class RecordingSurface {
  readonly #budget: number;
  readonly #upload: (source: TextureResource) => Upload;
  readonly #slots = new Map<TextureResource, Slot>();
  readonly #expand = new RetainedLayerDecoder();
  readonly #writer: RangeWriter;
  readonly #reader: RangeReader;
  #issued = 0;
  #busy = false;
  #closed = false;
  #discard = false;
  #epoch?: number;
  #metrics = { bytes: 0, peak: 0, uploads: 0, evictions: 0, repaints: 0, packets: 0, fallbacks: 0 };
  constructor(root: number, budget: number, upload: (source: TextureResource) => Upload) {
    if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError('Invalid upload budget');
    this.#budget = budget;
    this.#upload = upload;
    this.#writer = new RangeWriter(root);
    this.#reader = new RangeReader(root);
  }
  get metrics() {
    return { ...this.#metrics };
  }
  #drop(source: TextureResource, slot: Slot) {
    this.#slots.delete(source);
    this.#metrics.bytes -= slot.bytes;
    this.#metrics.evictions++;
    slot.release();
  }
  #reset() {
    this.#reader.clear();
    this.#writer.recover();
    this.#expand.clear();
    const errors: unknown[] = [];
    for (const [source, slot] of this.#slots) {
      try {
        this.#drop(source, slot);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Upload cleanup failed');
  }
  invalidate() {
    if (this.#busy) {
      this.#discard = true;
      return;
    }
    this.#busy = true;
    try {
      this.#reset();
    } finally {
      this.#busy = false;
    }
  }
  dispose() {
    if (this.#closed) return;
    this.#closed = true;
    this.invalidate();
  }

  submit(
    input: DrawFrame,
    epoch: number,
    revision: (source: TextureResource) => number,
    present: (frame: DrawFrame) => void,
    repaint: (frame: DrawFrame) => void,
  ) {
    if (this.#closed || this.#busy) throw new Error('Unavailable recording surface');
    this.#busy = true;
    this.#discard = false;
    try {
      if (this.#epoch !== epoch) {
        this.#reset();
        this.#epoch = epoch;
      }
      if (input.animations?.length || input.timelines?.length || input.bindings?.length)
        throw new Error('Expected a visual recording');
      const frame = this.#expand.decode(input);
      const needed = new Map<TextureResource, number>();
      let total = 0;
      for (const source of frame.resources) {
        const value = revision(source);
        if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(source.bytes) || source.bytes <= 0)
          throw new Error('Invalid upload description');
        if (!needed.has(source)) total += source.bytes;
        needed.set(source, value);
      }
      if (total > this.#budget) {
        this.#reader.clear();
        this.#writer.recover();
        this.#metrics.repaints++;
        this.#metrics.fallbacks++;
        if (!this.#discard) repaint(frame);
        return;
      }
      let missing = total;
      for (const [source, slot] of this.#slots) {
        if (!needed.has(source)) continue;
        if (needed.get(source) === slot.revision && source.bytes === slot.bytes) missing -= slot.bytes;
        else this.#drop(source, slot);
      }
      // Only nonparticipants can be evicted while building the new table.
      for (const [source, slot] of this.#slots) {
        if (this.#metrics.bytes + missing <= this.#budget) break;
        if (!needed.has(source)) this.#drop(source, slot);
      }
      const ids = new Map<TextureResource, number>(),
        textures = new Map<number, TextureResource>();
      for (const [source, value] of needed) {
        if (this.#discard) return;
        let slot = this.#slots.get(source);
        if (slot) this.#slots.delete(source);
        else {
          if (this.#issued === 0xffffffff) throw new Error('Upload generations exhausted');
          const lease = this.#upload(source);
          const t = lease.texture;
          if (
            t.bytes !== source.bytes ||
            t.width !== source.width ||
            t.height !== source.height ||
            t.mask !== source.mask
          ) {
            lease.release();
            throw new Error('Incompatible texture replica');
          }
          slot = { texture: t, release: () => lease.release(), token: ++this.#issued, bytes: t.bytes, revision: value };
          this.#metrics.bytes += slot.bytes;
          this.#metrics.peak = Math.max(this.#metrics.peak, this.#metrics.bytes);
          this.#metrics.uploads++;
        }
        this.#slots.set(source, slot);
        ids.set(source, slot.token);
        textures.set(slot.token, slot.texture);
      }
      if (this.#discard) return;
      const packet = this.#writer.stage(frame, epoch, ids);
      if (!Draw.base(new DataView(packet.buffer), 0)) this.#metrics.repaints++;
      this.#metrics.packets++;
      const serial = this.#reader.accept(packet, textures, present);
      if (!this.#discard) this.#writer.acknowledge(serial);
    } catch (error) {
      this.#discard = true;
      throw error;
    } finally {
      try {
        if (this.#discard) this.#reset();
      } finally {
        this.#busy = false;
      }
    }
  }
}
