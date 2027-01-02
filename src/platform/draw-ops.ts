/** The default draw protocol. Retained layers require explicit version 2 support on both sides. */
export const DRAW_COMMAND_VERSION = 1;
export const DRAW_COMMAND_STRIDE = 24;
export const DrawOp = {
  Rect: 0,
  Ring: 1,
  Gradient: 2,
  Image: 3,
  Glyph: 4,
  Glow: 5,
  Line: 6,
  Clip: 7,
  TextRun: 8,
  LayerOpen: 9,
  LayerReuse: 10,
  LayerClose: 11,
  InnerGlow: 12,
  Backdrop: 13,
} as const;
/** Where a layer's header holds what motion can change. */
export const layerFields = {
  anchorX: 6,
  anchorY: 7,
  opacity: 8,
  translateX: 9,
  translateY: 10,
  scaleX: 11,
  scaleY: 12,
  rotation: 13,
  cornerRadius: 14,
} as const;
export type LayerField = keyof typeof layerFields;
export const textured = (op: number) => op === DrawOp.Image || op === DrawOp.Glyph;

export function patchCode(commands: Float32Array, at: number) {
  return Math.floor((commands[at + 22] ?? 0) / 8);
}

export function checkTextRun(id: number, scale: number) {
  // Validate before conversion: a larger or fractional ID could round to a live run.
  if (!Number.isInteger(id) || id < 1 || id > 0xffffff) throw new Error('Invalid native text run ID');
  if (!(Math.fround(scale) > 0) || !Number.isFinite(Math.fround(scale)))
    throw new Error('Invalid native text draw scale');
}

export function checkTextFragment(version: number, format: number, fragment: number) {
  if (version !== 2 || format !== 2 || !Number.isInteger(fragment) || fragment < 1 || fragment > 0xffffff)
    throw new Error('Invalid native text fragment or version');
}
