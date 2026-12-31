import {
  DRAW_COMMAND_STRIDE as stride,
  DrawOp,
  RetainedLayerDecoder,
  type DrawFrame,
  type LayerProperties,
} from '../../src/core.ts';
import type { Color, Transform } from '../../src/motion/spec.ts';
import { expectClose } from './motion-samples.ts';
import { nth } from './narrow.ts';

interface LayerSnapshot extends LayerProperties {
  id: number;
  parent?: number;
  /** Includes descendants of a reused subtree. */
  reused: boolean;
  /** First rectangle directly in this layer, before group opacity. */
  color?: Color;
}

type Handle = { readonly id: number };
type LayerTarget = number | Handle | { readonly current: Handle | null };

/** Feed one snapshot reader each surface's submissions in order, not its redraws. */
export class LayerSnapshots {
  readonly #decoder = new RetainedLayerDecoder();
  #layers = new Map<number, LayerSnapshot>();
  #expanded?: DrawFrame;
  /** The most recent complete presentation; no new decode is needed for a redraw. */
  get frame() {
    return this.#expanded;
  }

  clear() {
    this.#decoder.clear();
    this.#expanded = undefined;
    this.#layers = new Map();
  }

  layer(target: LayerTarget) {
    if (typeof target === 'number') return this.#layers.get(target);
    const handle = 'current' in target ? target.current : target;
    if (!handle) throw new Error('No mounted layer target');
    return this.#layers.get(handle.id);
  }

  read(frame: DrawFrame): ReadonlyMap<number, LayerSnapshot> {
    // Validate and expand through the production decoder. Clear the visible
    // snapshot first so a rejected frame cannot leave a stale observation.
    this.#layers = new Map();
    this.#expanded = undefined;
    this.#expanded = this.#decoder.decode(frame);
    const { commands } = this.#expanded;
    const references = new Set<number>();
    for (let i = 0; i < frame.commands.length; i += stride)
      if (frame.commands[i] === DrawOp.LayerReuse) references.add(nth(frame.commands, i + 1));
    const stack: LayerSnapshot[] = [];
    for (let i = 0; i < commands.length; i += stride) {
      const field = (index: number) => nth(commands, i + index);
      const parent = stack.at(-1);
      switch (field(0)) {
        case DrawOp.LayerOpen: {
          const layer: LayerSnapshot = {
            id: field(1),
            parent: parent?.id,
            reused: !!parent?.reused || references.has(field(1)),
            x: field(2),
            y: field(3),
            w: field(4),
            h: field(5),
            anchorX: field(6),
            anchorY: field(7),
            opacity: field(8),
            translateX: field(9),
            translateY: field(10),
            scaleX: field(11),
            scaleY: field(12),
            rotation: field(13),
            cornerRadius: field(14),
            clip: !!field(15),
          };
          this.#layers.set(layer.id, layer);
          stack.push(layer);
          break;
        }
        case DrawOp.LayerClose:
          stack.pop();
          break;
        case DrawOp.Rect:
          if (parent && !parent.color) parent.color = [field(5), field(6), field(7), field(8)];
          break;
      }
    }
    return this.#layers;
  }
}

export function expectLayer(
  layer: LayerSnapshot | undefined,
  expected: Partial<LayerSnapshot> & { transform?: Transform },
  tolerance?: number,
): asserts layer is LayerSnapshot {
  if (!layer) throw new Error('Layer is not in the frame');
  const { transform, ...fields } = expected;
  if (transform) expectClose(layer, transform, tolerance, `layer ${layer.id} transform`);
  for (const key of Object.keys(fields) as (keyof LayerSnapshot)[]) {
    const name = `layer ${layer.id} ${key}`;
    const actual = layer[key],
      value = fields[key];
    if (typeof actual === 'number' && typeof value === 'number' && key !== 'id' && key !== 'parent')
      expectClose(actual, value, tolerance, name);
    else if (Array.isArray(actual) && Array.isArray(value)) expectClose(actual, value, tolerance, name);
    else if (actual !== value) throw new Error(`${name} is ${actual}, expected ${value}`);
  }
}
