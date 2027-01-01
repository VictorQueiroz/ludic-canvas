import { DRAW_COMMAND_STRIDE, DrawOp } from './draw-ops.ts';

export function sameNumbers(a: ArrayLike<number>, b: ArrayLike<number>) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The layers directly inside each layer of a picture, including those of a layer that it only names again. */
export function layersIn(
  commands: Float32Array,
  before: ReadonlyMap<number, readonly number[]> = new Map(),
): Map<number, number[]> {
  const inside = new Map<number, number[]>();
  const repeat = (id: number) => {
    const children = [...(before.get(id) ?? [])];
    inside.set(id, children);
    children.forEach(repeat);
  };
  const open: number[] = [];
  for (let at = 0; at < commands.length; at += DRAW_COMMAND_STRIDE) {
    const op = commands[at];
    if (op === DrawOp.LayerClose) open.pop();
    if (op !== DrawOp.LayerOpen && op !== DrawOp.LayerReuse) continue;
    const id = commands[at + 1] ?? 0;
    const parent = open.at(-1);
    if (parent !== undefined) inside.get(parent)?.push(id);
    if (op === DrawOp.LayerReuse) repeat(id);
    else {
      inside.set(id, []);
      open.push(id);
    }
  }
  return inside;
}
