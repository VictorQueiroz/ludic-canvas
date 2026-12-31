/** One round-capped path. Overlapping segments of a path never darken its joins. */
export interface MaskStroke {
  /** Polyline vertices, or a start followed by two control points and an endpoint per cubic. */
  points: readonly (readonly [x: number, y: number])[];
  curve?: 'polyline' | 'cubic';
  /** In drawing units. Default 1. */
  width?: number;
  /** From 0 to 1. Default 1. */
  opacity?: number;
}

/** A single-color drawing in a logical box. Strokes composite in source order. */
export interface StrokeMask {
  width: number;
  height: number;
  strokes: readonly MaskStroke[];
  /** Uniform centered fit. Default contain. */
  fit?: 'contain' | 'cover';
  /** Fade from full coverage at the top to zero at this fraction of the output height, in (0, 1]. */
  fadeEnd?: number;
}

type Point = readonly [number, number];
const coordinateLimit = 2 ** 20;

// For a cubic over a parameter interval of length 1/n, the chord error is
// bounded by max |B''| / (8 n²). Keep that below an eighth of a pixel.
function curvature(a: Point, b: Point, c: Point) {
  return Math.hypot(a[0] - 2 * b[0] + c[0], a[1] - 2 * b[1] + c[1]);
}
function cubic(a: number, b: number, c: number, d: number, t: number) {
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
}

/**
 * Rasterize white, straight RGBA pixels in top-down rows. Use Image tint for color.
 * Output is limited to 8192 per axis and 4 million pixels. Rejects excessive
 * geometry and raster work. Generate on size or path changes, not every frame.
 */
export function rasterizeStrokeMask(mask: StrokeMask, width: number, height: number): Uint8Array {
  if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 8192) || width * height > 4_000_000)
    throw new RangeError('Invalid stroke mask pixel dimensions');
  const { fit = 'contain', fadeEnd, strokes } = mask;
  if (
    ![mask.width, mask.height].every((n) => Number.isFinite(n) && n > 0) ||
    (fit !== 'contain' && fit !== 'cover') ||
    (fadeEnd !== undefined && !(fadeEnd > 0 && fadeEnd <= 1 && Number.isFinite(fadeEnd)))
  )
    throw new RangeError('Invalid stroke mask box, fit or fade');
  const scale = (fit === 'cover' ? Math.max : Math.min)(width / mask.width, height / mask.height);
  const ox = (width - mask.width * scale) / 2,
    oy = (height - mask.height * scale) / 2;
  if (
    !Number.isFinite(scale) ||
    !Number.isFinite(ox) ||
    !Number.isFinite(oy) ||
    !Array.isArray(strokes) ||
    strokes.length > 32768
  )
    throw new RangeError('Invalid stroke mask scale or stroke count');
  const pixels = new Uint8Array(width * height * 4);
  let pointsLeft = 65536,
    segmentsLeft = 131072,
    work = 32_000_000;
  const charge = (count: number) => {
    work -= count;
    if (work < 0) throw new RangeError('Stroke mask raster work limit exceeded');
  };
  for (const { points, curve = 'polyline', width: weight = 1, opacity = 1 } of strokes) {
    const thickness = weight * scale;
    if (
      !Array.isArray(points) ||
      points.length < 2 ||
      points.length > pointsLeft ||
      (curve !== 'polyline' && curve !== 'cubic') ||
      (curve === 'cubic' && (points.length - 1) % 3 !== 0) ||
      !Number.isFinite(weight) ||
      !(thickness > 0 && thickness <= coordinateLimit) ||
      !Number.isFinite(opacity) ||
      opacity < 0 ||
      opacity > 1
    )
      throw new RangeError('Invalid mask stroke');
    pointsLeft -= points.length;
    const path: readonly Point[] = points;
    const at = (i: number): Point => {
      const point = path[i];
      if (!point || point.length !== 2 || !Number.isFinite(point[0]) || !Number.isFinite(point[1]))
        throw new RangeError('Invalid mask point');
      const x = ox + scale * point[0],
        y = oy + scale * point[1];
      if (Math.abs(x) > coordinateLimit || Math.abs(y) > coordinateLimit)
        throw new RangeError('Mask point exceeds coordinate limit');
      return [x, y];
    };
    const reach = (Math.max(1, thickness) + 1) / 2,
      alpha = opacity * Math.min(1, thickness);
    let left = width,
      right = 0,
      top = height,
      bottom = 0;
    let [x, y] = at(0);
    function lineTo(ex: number, ey: number) {
      if (--segmentsLeft < 0) throw new RangeError('Stroke mask segment limit exceeded');
      const x0 = Math.max(0, Math.floor(Math.min(x, ex) - reach)),
        x1 = Math.min(width, Math.ceil(Math.max(x, ex) + reach));
      const y0 = Math.max(0, Math.floor(Math.min(y, ey) - reach)),
        y1 = Math.min(height, Math.ceil(Math.max(y, ey) + reach));
      if (x0 < x1 && y0 < y1) {
        charge(y1 - y0);
        left = Math.min(left, x0);
        right = Math.max(right, x1);
        top = Math.min(top, y0);
        bottom = Math.max(bottom, y1);
        const dx = ex - x,
          dy = ey - y,
          length2 = dx * dx + dy * dy;
        for (let row = y0; row < y1; row++) {
          const v = row + 0.5 - y;
          // Only the part of the center line within reach of this scanline
          // can contribute. A long diagonal must not scan a whole square.
          let start = x0,
            end = x1;
          if (Math.abs(dy) > reach) {
            const center = x + (v * dx) / dy;
            const radius = reach * (1 + Math.abs(dx / dy));
            start = Math.max(start, Math.floor(center - radius));
            end = Math.min(end, Math.ceil(center + radius));
          }
          if (start >= end) continue;
          charge(end - start);
          for (let col = start; col < end; col++) {
            const u = col + 0.5 - x;
            const t = length2 ? Math.max(0, Math.min(1, (u * dx + v * dy) / length2)) : 0;
            const distance = Math.sqrt((u - t * dx) ** 2 + (v - t * dy) ** 2);
            const index = (row * width + col) * 4;
            // Borrow the red byte for this stroke's coverage until final tint.
            if (distance < reach)
              pixels[index] = Math.max(pixels[index] ?? 0, Math.round(255 * Math.min(1, reach - distance)));
          }
        }
      }
      x = ex;
      y = ey;
    }
    if (curve === 'polyline') {
      for (let i = 1; i < points.length; i++) lineTo(...at(i));
    } else {
      for (let i = 1; i < points.length; i += 3) {
        const a: Point = [x, y],
          b = at(i),
          c = at(i + 1),
          d = at(i + 2);
        const count = Math.max(1, Math.ceil(Math.sqrt(6 * Math.max(curvature(a, b, c), curvature(b, c, d)))));
        for (let k = 1; k <= count; k++) {
          lineTo(cubic(a[0], b[0], c[0], d[0], k / count), cubic(a[1], b[1], c[1], d[1], k / count));
        }
      }
    }
    if (left >= right) continue;
    charge((right - left) * (bottom - top));
    for (let row = top; row < bottom; row++)
      for (let col = left; col < right; col++) {
        const i = (row * width + col) * 4;
        const a = (pixels[i] ?? 0) * alpha;
        pixels[i + 3] = Math.round(a + (pixels[i + 3] ?? 0) * (1 - a / 255));
        pixels[i] = 0;
      }
  }
  for (let row = 0; row < height; row++) {
    const keep = fadeEnd === undefined ? 1 : Math.max(0, 1 - (row + 0.5) / (height * fadeEnd));
    for (let i = row * width * 4; i < (row + 1) * width * 4; i += 4) {
      pixels[i] = pixels[i + 1] = pixels[i + 2] = 255;
      pixels[i + 3] = Math.round((pixels[i + 3] ?? 0) * keep);
    }
  }
  return pixels;
}
