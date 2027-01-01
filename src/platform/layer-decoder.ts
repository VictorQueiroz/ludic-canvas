import { DRAW_COMMAND_STRIDE as stride, DrawOp, textured, checkTextRun, checkTextFragment } from './draw-ops.ts';
import { checkId, type LayerRange } from './layer-cache.ts';
import type { DrawFrame } from './commands.ts';
import type { TextureResource } from './contracts.ts';

function checkSurface(data: Float32Array, at: number) {
  const shape = at + (data[at] === DrawOp.Gradient ? 14 : 11);
  const flags = data[shape] ?? 0;
  if (!flags) return;
  const w = data[at + 3] ?? 0,
    h = data[at + 4] ?? 0,
    padX = data[shape + 5] ?? 0,
    padY = data[shape + 6] ?? 0;
  if (
    !Number.isInteger(flags) ||
    flags < 4096 ||
    flags >= 8192 ||
    w <= 0 ||
    h <= 0 ||
    padX < 0 ||
    padY < 0 ||
    (data[at] === DrawOp.Ring && (data[at + 10] ?? 0) <= 0)
  )
    throw new Error('Invalid surface header');
  for (let i = 0; i < 4; i++) {
    const kind = (flags >> (2 * i)) & 3;
    const limit = kind === 2 ? h : kind === 3 ? w : Math.min(w, h);
    const radius = data[shape + 1 + i] ?? 0;
    if (radius < 0 || radius > limit / 2 || (kind === 2 && radius > padX) || (kind === 3 && radius > padY))
      throw new Error('Invalid surface radius');
    // An open join extends the stroke perpendicular to the flare.
    if (data[at] === DrawOp.Ring && radius > 0 && kind >= 2) {
      const horizontal = kind === 2;
      const edge = horizontal ? (i & 2 ? 10 : 8) : i & 1 ? 9 : 11;
      if (flags & (1 << edge) && (horizontal ? padY : padX) < (data[at + 10] ?? 0))
        throw new Error('Invalid surface join padding');
    }
  }
}

interface Retained {
  commands: Float32Array;
  resources: TextureResource[];
  layers: Map<number, LayerRange>;
}

/** One decoder per surface. Expands layer references into complete, balanced
 * local-coordinate display lists. Does not rasterize or flatten transforms. */
export class RetainedLayerDecoder {
  #last?: Retained;
  /** Forget all layer content on teardown or loss of continuity. */
  clear() {
    this.#last = undefined;
  }
  /** Call in submission order, even when presentation skips a frame. Returns an
   * owned frame. A rejected frame clears history and requires a full submission. */
  decode(frame: DrawFrame): DrawFrame {
    const previous = this.#last;
    this.clear();
    const { commands: data, version } = frame;
    if ((version !== 1 && version !== 2) || data.length % stride) throw new Error('Invalid draw frame');
    const resources = [...frame.resources],
      ids = new Map(resources.map((texture, i) => [texture, i]));
    const layers = new Map<number, LayerRange>(),
      stack: LayerRange[] = [];
    // Distinct reused branches cannot overlap, so the previous complete stream
    // bounds all extra storage. Validate before copying any duplicate branch.
    const out = new Float32Array(data.length + (version === 2 ? (previous?.commands.length ?? 0) : 0));
    let write = 0;
    function append(source: Float32Array, at: number, table: readonly TextureResource[]) {
      const op = source[at] ?? 0;
      if (
        !Number.isInteger(op) ||
        op < 0 ||
        (op > DrawOp.TextRun &&
          !(version === 2 && (op === DrawOp.LayerOpen || op === DrawOp.LayerReuse || op === DrawOp.LayerClose)))
      )
        throw new Error('Unsupported draw operation');
      for (let j = 0; j < stride; j++)
        if (!Number.isFinite(source[at + j])) throw new Error('Non-finite drawing command');
      if (op === DrawOp.TextRun) {
        checkTextRun(source[at + 1] ?? 0, source[at + 4] ?? 0);
        const format = source[at + 13] ?? 0,
          fragment = source[at + 14] ?? 0;
        if (format || fragment) checkTextFragment(version, format, fragment);
      }
      if (op === DrawOp.LayerOpen || op === DrawOp.LayerReuse) {
        const id = source[at + 1] ?? 0;
        checkId(id);
        if (layers.has(id)) throw new Error('Duplicate layer id');
        if (source[at + 15] !== 0 && source[at + 15] !== 1) throw new Error('Invalid layer clip');
        const layer = { open: write, close: -1 };
        layers.set(id, layer);
        stack.push(layer);
      } else if (op === DrawOp.LayerClose) {
        const layer = stack.pop();
        if (!layer) throw new Error('Unmatched layer close');
        layer.close = write;
      }
      if (version === 2 && op <= DrawOp.Gradient) checkSurface(source, at);
      out.set(source.subarray(at, at + stride), write);
      if (op === DrawOp.LayerReuse) out[write] = DrawOp.LayerOpen;
      if (textured(op)) {
        const slot = source[at + 13] ?? 0,
          texture = table[slot];
        if (!Number.isInteger(slot) || !texture) throw new Error('Unknown texture');
        if (table !== frame.resources) {
          let index = ids.get(texture);
          if (index === undefined) {
            index = resources.length;
            resources.push(texture);
            ids.set(texture, index);
          }
          out[write + 13] = index;
        }
      }
      write += stride;
    }
    for (let at = 0; at < data.length; at += stride) {
      append(data, at, frame.resources);
      if (data[at] === DrawOp.LayerReuse) {
        const layer = previous?.layers.get(data[at + 1] ?? 0);
        if (!previous || !layer) throw new Error('Unknown retained layer');
        for (let i = layer.open + stride; i <= layer.close; i += stride)
          append(previous.commands, i, previous.resources);
      }
    }
    if (stack.length) throw new Error('Unclosed layer');
    const commands = out.slice(0, write);
    if (version === 2) this.#last = { commands, resources, layers };
    return { ...frame, commands: commands.slice(), resources: [...resources] };
  }
}
