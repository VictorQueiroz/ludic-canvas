import type { CornerTreatment, EdgeEnd, ViewStyle } from './types.ts';

/** Clockwise edges, but corners in row-major order for the shader's quadrant lookup. */
export interface Treatments {
  /** Two bits per corner (round, scoop, horizontal or vertical flare). Bits 8–11
   * omit top/right/bottom/left strokes respectively. Bit 12 identifies a treated surface. */
  flags: number;
  /** Top left, top right, bottom left and bottom right, in device pixels. */
  radii: readonly [number, number, number, number];
  /** Additional paint bounds beyond the box in device pixels, before antialiasing. */
  overhang: { left: number; top: number; right: number; bottom: number };
}

/** Width, height and fallback radius are in paint space. Scale authored lengths into that same space. */
export function resolveTreatments(
  style: ViewStyle,
  width: number,
  height: number,
  radius: number,
  unit: number,
): Treatments | undefined {
  const { corners, edges } = style;
  if (!corners && !edges) return;
  const { top, right, bottom, left } = edges ?? {};
  const overhang = { left: 0, top: 0, right: 0, bottom: 0 };
  const widthInPixels = (style.borderWidth ?? (style.borderColor ? 1 : 0)) * unit;
  const stroke = Number.isFinite(widthInPixels) ? Math.max(0, widthInPixels) : 0;
  // The presence bit distinguishes four independent round corners from an ordinary box.
  let flags = 1 << 12;
  if (top?.border === false) flags |= 1 << 8;
  if (right?.border === false) flags |= 1 << 9;
  if (bottom?.border === false) flags |= 1 << 10;
  if (left?.border === false) flags |= 1 << 11;

  function corner(index: number, base?: CornerTreatment, horizontal?: EdgeEnd, vertical?: EdgeEnd) {
    // A positive flare replaces its corner. Horizontal edges win at a shared endpoint.
    const alongX = horizontal && Number.isFinite(horizontal.radius) && horizontal.radius > 0;
    const alongY = !alongX && vertical && Number.isFinite(vertical.radius) && vertical.radius > 0;
    const kind = alongX ? 2 : alongY ? 3 : base?.shape === 'scoop' ? 1 : 0;
    flags |= kind << (index * 2);
    const treatment = alongX ? horizontal : alongY ? vertical : base;
    const requested = treatment ? treatment.radius * unit : radius;
    // Each arc stays in its own quadrant. An outward flare consumes only the perpendicular side.
    const limit = alongX ? height : alongY ? width : Math.min(width, height);
    const r = Number.isFinite(requested) ? Math.max(0, Math.min(requested, limit / 2)) : 0;
    if (r > 0 && (alongX || alongY)) {
      const x = index & 1 ? 'right' : 'left';
      const y = index & 2 ? 'bottom' : 'top';
      const side = alongX ? x : y;
      overhang[side] = Math.max(overhang[side], r);
      // A flare's inside stroke reaches one stroke width beyond its open edge.
      const join = alongX ? y : x;
      if (edges?.[join]?.border === false) overhang[join] = Math.max(overhang[join], stroke);
    }
    return r;
  }
  const radii = [
    corner(0, corners?.topLeft, top?.start, left?.start),
    corner(1, corners?.topRight, top?.end, right?.start),
    corner(2, corners?.bottomLeft, bottom?.start, left?.end),
    corner(3, corners?.bottomRight, bottom?.end, right?.end),
  ] as const;
  return { flags, radii, overhang };
}

/** Share the surface mask for effects on ordinary rounded boxes, too. */
export function roundedBox(width: number, height: number, radius: number): Treatments {
  const r = Number.isFinite(radius) ? Math.max(0, Math.min(radius, width / 2, height / 2)) : 0;
  return {
    flags: 1 << 12,
    radii: [r, r, r, r],
    overhang: { left: 0, right: 0, top: 0, bottom: 0 },
  };
}
