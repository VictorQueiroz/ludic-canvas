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
  // 8 is reserved for native text runs.
  LayerOpen: 9,
  LayerReuse: 10,
  LayerClose: 11,
} as const;
export const textured = (op: number) => op === DrawOp.Image || op === DrawOp.Glyph;
