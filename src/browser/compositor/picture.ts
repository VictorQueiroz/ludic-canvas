import type { LayerProperties } from '../../platform/contracts.ts';
import { DRAW_COMMAND_STRIDE, DrawOp } from '../../platform/draw-ops.ts';
import { intersect, layerBounds, type LayerTransform } from '../../platform/layer-geometry.ts';
import type { Box } from '../../runtime/nodes.ts';

/** A layer as the worker holds it. The body names the layers inside, with their latest headers. */
export interface Layer {
  parent: number;
  header: Float32Array;
  body: Float32Array;
  inside: readonly number[];
}
/** Every layer of a picture. The surface itself is layer 0, which no node has. */
export type Layers = ReadonlyMap<number, Layer>;
/** Where a layer shows, or every place that counts. */
export type Poses = (id: number, header: Float32Array) => readonly LayerTransform[];

const surface = 0;
const nothing = new Float32Array(DRAW_COMMAND_STRIDE);
const opens = (op: number | undefined) => op === DrawOp.LayerOpen || op === DrawOp.LayerReuse;

/** Reads a picture, whose commands must not change afterwards. `before` holds the layers it only names again. */
export function readLayers(commands: Float32Array, before: Layers = new Map()): Map<number, Layer> {
  const layers = new Map<number, Layer>();
  const repeat = (id: number, parent: number, header: Float32Array) => {
    const old = before.get(id);
    layers.set(id, { parent, header, body: old?.body ?? nothing.subarray(0, 0), inside: old?.inside ?? [] });
    for (const child of old?.inside ?? []) repeat(child, id, before.get(child)?.header ?? nothing);
  };
  const open: { id: number; header: Float32Array; start: number; inside: number[] }[] = [
    { id: surface, header: nothing, start: 0, inside: [] },
  ];
  const close = (end: number) => {
    const layer = open.pop();
    if (!layer) return;
    const { id, header, start, inside } = layer;
    layers.set(id, { parent: open.at(-1)?.id ?? surface, header, body: commands.subarray(start, end), inside });
  };
  for (let at = 0; at < commands.length; at += DRAW_COMMAND_STRIDE) {
    const op = commands[at];
    if (op === DrawOp.LayerClose) close(at);
    if (!opens(op)) continue;
    const id = commands[at + 1] ?? 0;
    const header = commands.subarray(at, at + DRAW_COMMAND_STRIDE);
    const parent = open.at(-1);
    parent?.inside.push(id);
    if (op === DrawOp.LayerReuse) repeat(id, parent?.id ?? surface, header);
    else open.push({ id, header, start: at + DRAW_COMMAND_STRIDE, inside: [] });
  }
  close(commands.length);
  return layers;
}

export function headerOf(header: Float32Array): LayerProperties {
  const [, , x = 0, y = 0, w = 0, h = 0, anchorX = 0, anchorY = 0, opacity = 1, translateX = 0, translateY = 0] =
    header;
  const [scaleX = 1, scaleY = 1, rotation = 0, cornerRadius = 0, clip = 0] = header.subarray(11);
  return {
    ...{ x, y, w, h, anchorX, anchorY, opacity, translateX, translateY },
    ...{ scaleX, scaleY, rotation, cornerRadius, clip: clip !== 0 },
  };
}

export const join = (a: Box | undefined, b: Box | undefined): Box | undefined => {
  if (!a || !b) return a ?? b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The box of one drawing record. */
function drawn(body: Float32Array, at: number): Box | undefined {
  const field = (index: number) => body[at + index] ?? 0;
  const [a, b, c, d] = [field(1), field(2), field(3), field(4)];
  const op = field(0);
  if (op === DrawOp.Glow) return { x: a - c, y: b - d, w: 2 * c, h: 2 * d };
  if (op === DrawOp.Line) {
    const half = field(9) / 2;
    return {
      ...{ x: Math.min(a, c) - half, y: Math.min(b, d) - half },
      ...{ w: Math.abs(a - c) + 2 * half, h: Math.abs(b - d) + 2 * half },
    };
  }
  if (op === DrawOp.Glyph || op === DrawOp.Image) return { x: a, y: b, w: c, h: d };
  // A treated shape says how far it reaches over its box. One more pixel is for soft edges.
  const tail = op === DrawOp.Gradient || op === DrawOp.InnerGlow || op === DrawOp.Backdrop ? 14 : 11;
  const treated = field(tail) >= 4096;
  const x = 1 + (treated ? field(tail + 5) : 0);
  const y = 1 + (treated ? field(tail + 6) : 0);
  return { x: a - x, y: b - y, w: c + 2 * x, h: d + 2 * y };
}

/** A record or a layer in another layer, which cuts it to `clip`. A layer's box is in its own coordinates. */
interface Item {
  box: Box;
  /** Zero for a record. */
  layer: number;
  clip: Box | undefined;
}
/** Calls `visit` with each record and each layer directly inside a layer. Without a box it draws nothing. */
function items(layers: Layers, id: number, poses: Poses, visit: (item: Item | undefined, layer: number) => void) {
  const body = layers.get(id)?.body;
  if (!body) return;
  let clip: Box | undefined;
  const report = (box: Box | undefined, layer: number) => {
    visit(box && box.w > 0 && box.h > 0 ? { box, layer, clip } : undefined, layer);
  };
  for (let at = 0, depth = 0; at < body.length; at += DRAW_COMMAND_STRIDE) {
    const op = body[at];
    if (op === DrawOp.LayerClose) depth--;
    else if (opens(op)) {
      const child = body[at + 1] ?? 0;
      if (!depth) report(extentOf(layers, child, poses), child);
      if (op === DrawOp.LayerOpen) depth++;
    } else if (depth) continue;
    else if (op === DrawOp.Clip)
      clip = body[at + 1]
        ? { x: body[at + 2] ?? 0, y: body[at + 3] ?? 0, w: body[at + 4] ?? 0, h: body[at + 5] ?? 0 }
        : undefined;
    else report(drawn(body, at), surface);
  }
}
/** The room that an item takes in the layer around it. */
function roomOf(layers: Layers, { box, layer, clip }: Item, poses: Poses): Box | undefined {
  const header = layers.get(layer)?.header ?? nothing;
  const whole =
    layer === surface
      ? box
      : poses(layer, header)
          .map((pose) => layerBounds(pose, box))
          .reduce<Box | undefined>(join, undefined);
  const seen = whole && clip ? intersect(whole, clip) : whole;
  return seen && seen.w > 0 && seen.h > 0 ? seen : undefined;
}

/** Everything that a layer draws, in its own coordinates. */
export function extentOf(layers: Layers, id: number, poses: Poses): Box | undefined {
  let whole: Box | undefined;
  items(layers, id, poses, (item) => {
    whole = join(whole, item && roomOf(layers, item, poses));
  });
  return whole;
}

/** Something that is drawn after a layer, and the layers around it from the inside out. */
export interface Above extends Item {
  around: readonly number[];
}
/** Everything that is drawn after a layer and not inside it. */
export function above(layers: Layers, id: number, poses: Poses): Above[] {
  const found: Above[] = [];
  for (let at = id; at !== surface;) {
    const parent = layers.get(at)?.parent;
    if (parent === undefined) break;
    const around: number[] = [];
    for (let up = parent; up !== surface; up = layers.get(up)?.parent ?? surface) around.push(up);
    let after = false;
    const child = at;
    items(layers, parent, poses, (item, layer) => {
      if (after && item) found.push({ ...item, around });
      if (layer === child) after = true;
    });
    at = parent;
  }
  return found;
}
/** Whether it is drawn over an area of the surface. */
export function reaches(layers: Layers, item: Above, area: Box, poses: Poses): boolean {
  let box = roomOf(layers, item, poses);
  for (const up of item.around) {
    const pose = poses(up, layers.get(up)?.header ?? nothing)[0];
    if (box && pose) box = layerBounds(pose, box);
  }
  return !!box && overlap(box, area);
}
/** Whether something is drawn over an area of the surface after a layer. */
export const covers = (layers: Layers, id: number, area: Box, poses: Poses) =>
  above(layers, id, poses).some((item) => reaches(layers, item, area, poses));

const sameNumbers = (a: Float32Array, b: Float32Array) =>
  a === b || (a.length === b.length && a.every((v, i) => v === b[i]));
/** Whether a layer draws the same in both pictures, wherever it is. */
export function sameBody(a: Layers, b: Layers, id: number): boolean {
  const before = a.get(id);
  const now = b.get(id);
  if (!before || !now) return before === now;
  // A body can name a layer that the other one repeats in full, so a difference here may be none on screen.
  return sameNumbers(before.body, now.body) && now.inside.every((child) => sameBody(a, b, child));
}
/** Whether something in a layer moves by itself: a pulse, or dashes that march. */
export function clocked(layers: Layers, id: number): boolean {
  const layer = layers.get(id);
  if (!layer) return false;
  const { body, inside } = layer;
  for (let at = 0; at < body.length; at += DRAW_COMMAND_STRIDE)
    if (
      (body[at] === DrawOp.Glow && body[at + 10] !== 0) ||
      (body[at] === DrawOp.Line && (body[at + 10] ?? 0) > 0 && body[at + 11] !== 0)
    )
      return true;
  return inside.some((child) => clocked(layers, child));
}
/** Whether something in a layer blurs what is behind it, which a canvas of its own does not have. */
export function blurs(layers: Layers, id: number): boolean {
  const layer = layers.get(id);
  if (!layer) return false;
  for (let at = 0; at < layer.body.length; at += DRAW_COMMAND_STRIDE)
    if (layer.body[at] === DrawOp.Backdrop) return true;
  return layer.inside.some((child) => blurs(layers, child));
}
/** Whether `inner` is the layer `outer`, or inside it. */
export function within(layers: Layers, inner: number, outer: number): boolean {
  for (let at: number | undefined = inner; at !== undefined && at !== surface; at = layers.get(at)?.parent)
    if (at === outer) return true;
  return false;
}
