import type { RenderContext, Rgba } from '../platform/contracts.ts';
import type { Box } from './nodes.ts';
import type { ViewProps } from './types.ts';

export function indeterminate({ progressRing, progressBar }: ViewProps) {
  return (progressRing && progressRing.value === undefined) || (progressBar && progressBar.value === undefined);
}

const turn = 2 * Math.PI;
const cycle = (ms: number, period: number) => (((ms % period) + period) % period) / period;

function dim(color: Rgba, amount: number): Rgba {
  return [color[0] * amount, color[1] * amount, color[2] * amount, color[3] * amount];
}

/** Geometry uses device pixels. An absent clock freezes the indeterminate phase. */
export function drawProgressBar(
  batch: RenderContext,
  box: Box,
  color: Rgba,
  value: number | undefined,
  time: number | undefined,
  reduced: boolean,
) {
  const { x, y, w, h } = box;
  if (value !== undefined) {
    if (value > 0) batch.rect(x, y, w * value, h, color);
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
}

export function drawProgressRing(
  batch: RenderContext,
  box: Box,
  color: Rgba,
  track: Rgba | undefined,
  width: number,
  value: number | undefined,
  time: number | undefined,
) {
  const size = Math.min(box.w, box.h),
    stroke = Math.min(width, size / 2);
  if (!Number.isFinite(stroke) || stroke <= 0) return;
  const radius = (size - stroke) / 2;
  const cx = box.x + box.w / 2,
    cy = box.y + box.h / 2;
  // Capsule segments use the existing portable line command. Keep a fixed
  // angular density for both the complete track and its visible prefix.
  function arc(start: number, fraction: number, rgba: Rgba) {
    if (fraction <= 0 || rgba[3] <= 0) return;
    const steps = Math.max(2, Math.ceil(fraction * 40));
    let x = cx + Math.cos(start) * radius,
      y = cy + Math.sin(start) * radius;
    for (let i = 1; i <= steps; i++) {
      const angle = start + (turn * fraction * i) / steps;
      const nx = cx + Math.cos(angle) * radius,
        ny = cy + Math.sin(angle) * radius;
      batch.line(x, y, nx, ny, stroke, rgba);
      x = nx;
      y = ny;
    }
  }
  const top = -Math.PI / 2;
  arc(top, 1, track ?? dim(color, 0.25));
  if (value === undefined) arc(top + turn * cycle(time ?? 0, 900), 0.75, color);
  else arc(top, value, color);
}
