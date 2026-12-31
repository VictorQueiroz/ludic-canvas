import type { GL } from '../gfx/gl.ts';

/** Negotiate once per device (and again after a WebGL restore), not per frame. */
export function backingLimit(requested: number, textureLimit: number, gl?: GL) {
  if (!gl) return Math.min(requested, textureLimit);
  const [width = 0, height = 0] = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
  return Math.min(requested, textureLimit, Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)), width, height);
}

const pixels = (length: number, scale: number) => Math.max(1, Math.round(length * scale));

export function managedBacking(cssWidth: number, cssHeight: number, target: number, limit?: number) {
  const width = pixels(cssWidth, target);
  const layoutScale = cssWidth > 0 ? width / cssWidth : 1;
  const longest = Math.max(cssWidth, cssHeight);
  if (limit !== undefined && longest * target > limit) {
    // The short dimension may round up to a single pixel. Do not infer the
    // shared scale from that axis or quantize Yoga positions to that grid.
    const scale = limit / longest;
    return {
      width: pixels(cssWidth, scale),
      height: pixels(cssHeight, scale),
      dpr: cssWidth > 0 ? scale : 1,
      layoutScale,
    };
  }
  return { width, height: pixels(cssHeight, target), dpr: layoutScale, layoutScale };
}
