import type { Treatments } from '../runtime/treatments.ts';

// Each root reuses one RGBA/BGRA8 scratch image. Cap the extra allocation at
// 64 MiB and copy only pixels reachable by this pane's bilinear samples.
export function backdropRegion(
  width: number,
  height: number,
  sx: number,
  sy: number,
  x: number,
  y: number,
  w: number,
  h: number,
  sigma: number,
  shape: Treatments,
) {
  if (width * height > 16 * 1024 * 1024 || !(sx > 0 && sy > 0)) return;
  const { left, right, top, bottom } = shape.overhang;
  // Antialiasing uses draw coordinates, but linear filtering also reaches
  // adjacent physical texels on an undersampled backing surface.
  const padX = 2 * sigma + 2 * Math.max(1, 1 / sx);
  const padY = 2 * sigma + 2 * Math.max(1, 1 / sy);
  const x0 = Math.max(0, Math.floor((x - left - padX) * sx));
  const y0 = Math.max(0, Math.floor((y - top - padY) * sy));
  const x1 = Math.min(width, Math.ceil((x + w + right + padX) * sx));
  const y1 = Math.min(height, Math.ceil((y + h + bottom + padY) * sy));
  if (!(x1 > x0 && y1 > y0)) return;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
