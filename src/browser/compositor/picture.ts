import { DRAW_COMMAND_STRIDE, DrawOp } from '../../platform/draw-ops.ts';

/** Every layer of a picture, with the layers directly inside it. */
export type Layers = ReadonlyMap<number, readonly number[]>;

/** Finds the layers of a picture. `before` knows what is inside those that it only names again. */
export function readLayers(commands: Float32Array, before: Layers = new Map()): Layers {
  const layers = new Map<number, readonly number[]>();
  const repeat = (id: number) => {
    const inside = before.get(id) ?? [];
    layers.set(id, inside);
    inside.forEach(repeat);
  };
  const open: number[][] = [];
  for (let at = 0; at < commands.length; at += DRAW_COMMAND_STRIDE) {
    const op = commands[at];
    if (op === DrawOp.LayerClose) open.pop();
    if (op !== DrawOp.LayerOpen && op !== DrawOp.LayerReuse) continue;
    const id = commands[at + 1] ?? 0;
    open.at(-1)?.push(id);
    if (op === DrawOp.LayerReuse) repeat(id);
    else {
      const inside: number[] = [];
      layers.set(id, inside);
      open.push(inside);
    }
  }
  return layers;
}
