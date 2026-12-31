import type { DrawFrame } from '../../platform/commands.ts';
import { DRAW_COMMAND_STRIDE, DrawOp } from '../../platform/draw-ops.ts';
import { layerTransform, type LayerTransform, type PresentedTransforms } from '../../platform/layer-geometry.ts';

// The mailbox owns a complete, validated recording. Resolve placement once
// per visible revision, not once per pointer sample. Use the actual CSS DPR,
// not the rounded backing-store ratio. Dynamic compositors supply sampled
// commands instead of exposing model targets as presentation.
export function presentedLayers(frame: DrawFrame, dpr: number): PresentedTransforms {
  if (!Number.isFinite(dpr) || dpr <= 0) throw new RangeError('Invalid presentation scale');
  const out: Record<number, LayerTransform> = {};
  Reflect.setPrototypeOf(out, null);
  const stack: LayerTransform[] = [];
  // A validated recording holds whole records, so these reads are always in range.
  const c = frame.commands;
  for (let i = 0; i < c.length; i += DRAW_COMMAND_STRIDE) {
    if (c[i] === DrawOp.LayerClose) stack.pop();
    else if (c[i] === DrawOp.LayerOpen) {
      const matrix = layerTransform(
        {
          x: c[i + 2] ?? 0,
          y: c[i + 3] ?? 0,
          w: c[i + 4] ?? 0,
          h: c[i + 5] ?? 0,
          anchorX: c[i + 6] ?? 0,
          anchorY: c[i + 7] ?? 0,
          opacity: c[i + 8] ?? 0,
          translateX: c[i + 9] ?? 0,
          translateY: c[i + 10] ?? 0,
          scaleX: c[i + 11] ?? 0,
          scaleY: c[i + 12] ?? 0,
          rotation: c[i + 13] ?? 0,
          cornerRadius: c[i + 14] ?? 0,
          clip: !!c[i + 15],
        },
        dpr,
        stack.at(-1),
      );
      out[c[i + 1] ?? 0] = matrix;
      stack.push(matrix);
    }
  }
  return out;
}
