import type { RenderContext, Rgba } from '../platform/contracts.ts';
import { barSpec, barPulseSpec, ringSpec, openEffect, canLoop, identity } from './motion/decorations.ts';
import type { Box, HostNode } from './nodes.ts';
import type { ViewProps } from './types.ts';

export function indeterminate({ progressRing, progressBar }: ViewProps) {
  return (progressRing && progressRing.value === undefined) || (progressBar && progressBar.value === undefined);
}

const turn = 2 * Math.PI;
const cycle = (ms: number, period: number) => (Number.isFinite(ms) ? (((ms % period) + period) % period) / period : 0);

function dim(color: Rgba, amount: number): Rgba {
  return [color[0] * amount, color[1] * amount, color[2] * amount, color[3] * amount];
}

/** Geometry uses device pixels. Return true only when the painter must sample again. */
export function drawProgressBar(
  batch: RenderContext,
  node: HostNode,
  scale: number,
  box: Box,
  color: Rgba,
  value: number | undefined,
  time: number | undefined,
  reduced: boolean,
) {
  const { x, y, w, h } = box;
  if (value !== undefined) {
    if (value > 0) batch.rect(x, y, w * value, h, color);
    return false;
  } else if (time !== undefined && canLoop(batch, node)) {
    if (reduced) {
      openEffect(batch, node, 'pulse', String(scale), () => ({
        property: 'opacity',
        target: 0.25,
        spec: barPulseSpec(time, scale),
      }));
      batch.rect(x, y, w, h, color);
    } else {
      const bit = w / 50;
      openEffect(
        batch,
        node,
        'sweep',
        scale + ':' + bit,
        () => ({ property: 'transform', target: identity, spec: barSpec(bit, time, scale) }),
        { x, y, w: bit, h },
      );
      batch.rect(0, 0, bit, h, color);
    }
    batch.closeLayer?.();
    return false;
  } else if (reduced) {
    const pulse = time === undefined ? 0.5 : 0.5 - 0.25 * Math.cos(cycle(time, 2000) * turn);
    batch.rect(x, y, w, h, dim(color, pulse));
  } else {
    // The bit is one fiftieth of the track. Grow and shrink about its
    // center so the leading and trailing edges both advance continuously.
    const bit = w / 50,
      t = cycle(time ?? 0, 4000);
    const half = (bit * (1 + 4 * Math.min(t, 1 - t))) / 2;
    const center = bit * (0.5 + (t < 0.5 ? 50 * t : 25 + 48 * (t - 0.5)));
    const left = Math.max(0, center - half);
    batch.rect(x + left, y, Math.min(w, center + half) - left, h, color);
  }
  return time !== undefined;
}

/** As for bars, a frozen phase or host-owned rotation needs no painter ticks. */
export function drawProgressRing(
  batch: RenderContext,
  box: Box,
  color: Rgba,
  track: Rgba | undefined,
  width: number,
  value: number | undefined,
  time: number | undefined,
  node?: HostNode,
  scale = 1,
  offsetX = 0,
  offsetY = 0,
) {
  const size = Math.min(box.w, box.h),
    stroke = Math.min(width, size / 2);
  if (!Number.isFinite(stroke) || stroke <= 0) return false;
  const radius = (size - stroke) / 2;
  let cx = box.x + box.w / 2,
    cy = box.y + box.h / 2;
  if (![cx, cy, size, Math.abs(cx) + size / 2, Math.abs(cy) + size / 2].every((v) => Number.isFinite(Math.fround(v))))
    return false;
  function arc(start: number, fraction: number, rgba: Rgba) {
    if (fraction <= 0 || rgba[3] <= 0) return;
    if (fraction >= 1) {
      batch.ring(cx - size / 2, cy - size / 2, size, size, rgba, size / 2, stroke);
      return;
    }
    const half = fraction * Math.PI;
    const direction = [Math.cos(start + half), Math.sin(start + half), Math.cos(half), Math.sin(half)] as const;
    if (batch.arc) batch.arc(cx, cy, radius, stroke, rgba, direction);
    else rasterArc(batch, cx + offsetX, cy + offsetY, radius, stroke, rgba, direction, offsetX, offsetY);
  }
  const top = -Math.PI / 2;
  arc(top, 1, track ?? dim(color, 0.25));
  if (value === undefined && time !== undefined && node && batch.arc && canLoop(batch, node)) {
    openEffect(
      batch,
      node,
      'arc',
      String(scale),
      () => ({ property: 'rotation', target: turn, spec: ringSpec(time, scale) }),
      box,
    );
    cx = box.w / 2;
    cy = box.h / 2;
    arc(top, 0.75, color);
    batch.closeLayer?.();
  } else if (value === undefined) {
    arc(top + turn * cycle(time ?? 0, 900), 0.75, color);
    return time !== undefined;
  } else arc(top, value, color);
  return false;
}

// Legacy command streams have no arc operation. Emit nonoverlapping scanline
// runs, not a chain of capsules that blends every joint twice. Sample at device
// resolution for ordinary controls and bound both loops for oversized boxes.
function rasterArc(
  batch: RenderContext,
  cx: number,
  cy: number,
  radius: number,
  width: number,
  color: Rgba,
  [ux, uy, ex, ey]: readonly [number, number, number, number],
  offsetX: number,
  offsetY: number,
) {
  const size = 2 * radius + width;
  const limit = 256;
  // Leave one sample on either side for antialiasing.
  const step = Math.max(1, Math.ceil(size / (limit - 2)));
  const count = Math.min(limit, Math.ceil(size / step) + 2);
  const left = Math.round(cx - (count * step) / 2),
    top = Math.round(cy - (count * step) / 2);
  for (let row = 0; row < count; row++) {
    const y = top + row * step;
    const dy = y + step / 2 - cy;
    let coverage = 0,
      begin = 0;
    for (let col = 0; col <= count; col++) {
      const dx = left + (col + 0.5) * step - cx;
      const along = dx * ux + dy * uy,
        across = Math.abs(dy * ux - dx * uy);
      const dist =
        across * ex > along * ey
          ? Math.hypot(along - radius * ex, across - radius * ey)
          : Math.abs(Math.hypot(dx, dy) - radius);
      const next = col === count ? 0 : Math.max(0, Math.min(1, width / step, 0.5 + (width / 2 - dist) / step));
      if (next === coverage) continue;
      if (coverage > 0)
        batch.rect(
          left + begin * step - offsetX,
          y - offsetY,
          (col - begin) * step,
          step,
          coverage === 1 ? color : dim(color, coverage),
        );
      coverage = next;
      begin = col;
    }
  }
}
