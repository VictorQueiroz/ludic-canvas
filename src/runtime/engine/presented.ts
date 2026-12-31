import type { DrawFrame } from '../../platform/commands.ts';
import { DRAW_COMMAND_STRIDE, DrawOp } from '../../platform/draw-ops.ts';
import { layerTransform, type LayerTransform, type PresentedTransforms } from '../../platform/layer-geometry.ts';

// The mailbox owns a complete, validated recording. Resolve placement once
// per visible revision, not once per pointer sample. Use the actual CSS DPR,
// not the rounded backing-store ratio. Dynamic compositors supply sampled
// commands instead of exposing model targets as presentation.
export function presentedLayers(frame: DrawFrame, dpr: number): PresentedTransforms {
  if (!Number.isFinite(dpr) || dpr <= 0) throw new RangeError('Invalid presentation scale');
  const out: Record<number, LayerTransform> = Object.create(null);
  const stack: LayerTransform[] = [];
  const c = frame.commands;
  for (let i = 0; i < c.length; i += DRAW_COMMAND_STRIDE) {
    if (c[i] === DrawOp.LayerClose) stack.pop();
    else if (c[i] === DrawOp.LayerOpen) {
      const matrix = layerTransform(
        {
          x: c[i + 2]!,
          y: c[i + 3]!,
          w: c[i + 4]!,
          h: c[i + 5]!,
          anchorX: c[i + 6]!,
          anchorY: c[i + 7]!,
          opacity: c[i + 8]!,
          translateX: c[i + 9]!,
          translateY: c[i + 10]!,
          scaleX: c[i + 11]!,
          scaleY: c[i + 12]!,
          rotation: c[i + 13]!,
          cornerRadius: c[i + 14]!,
          clip: !!c[i + 15],
        },
        dpr,
        stack.at(-1),
      );
      out[c[i + 1]!] = matrix;
      stack.push(matrix);
    }
  }
  return out;
}
