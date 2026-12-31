import { present } from '../present.ts';
import type { Font } from './font.ts';
import type { RenderContext, TextureResource } from '../platform/contracts.ts';
import type { DrawFrame } from '../platform/commands.ts';
import { DrawOp, DRAW_COMMAND_STRIDE as stride } from '../platform/draw-ops.ts';
import { RangeReader } from '../runtime/engine/ranges.ts';

// The flat browser path consumes complete v1 draws. Reject layered content
// and unresolved text before mutating the target; use the ordinary painter
// for those frames. Texture and font lifetimes belong to the surface.
export class FlatReplay {
  readonly #reader: RangeReader;
  constructor(root: number) {
    this.#reader = new RangeReader(root);
  }
  invalidate() {
    this.#reader.clear();
  }
  submit(
    packet: Uint8Array,
    resources: ReadonlyMap<number, TextureResource>,
    fonts: ReadonlyMap<TextureResource, Font>,
    batch: RenderContext,
  ) {
    return this.#reader.accept(packet, resources, (frame) => paint(frame, fonts, batch));
  }
}

function paint(frame: DrawFrame, fonts: ReadonlyMap<TextureResource, Font>, batch: RenderContext) {
  if (frame.version !== 1) throw new Error('Expected flat draws');
  const c = frame.commands;
  // The reader accepts only whole records, so these reads are always in range.
  const tuple = (at: number): [number, number, number, number] => [
    c[at] ?? 0,
    c[at + 1] ?? 0,
    c[at + 2] ?? 0,
    c[at + 3] ?? 0,
  ];
  const resource = (i: number) => present(frame.resources[c[i + 13] ?? -1], 'flat texture');
  for (let i = 0; i < c.length; i += stride) {
    if ((c[i] ?? 0) > DrawOp.Clip) throw new Error('Unsupported flat command');
    if (c[i] === DrawOp.Glyph && fonts.get(resource(i))?.texture !== resource(i))
      throw new Error('Missing glyph atlas');
  }
  batch.begin(frame.width, frame.height, frame.time, frame.physicalWidth, frame.physicalHeight);
  try {
    for (let i = 0; i < c.length; i += stride) {
      const x = c[i + 1] ?? 0,
        y = c[i + 2] ?? 0,
        w = c[i + 3] ?? 0,
        h = c[i + 4] ?? 0;
      const color = tuple(i + 5),
        a = c[i + 9] ?? 0,
        b = c[i + 10] ?? 0,
        d = c[i + 11] ?? 0;
      switch (c[i]) {
        case DrawOp.Clip:
          batch.setClip(x ? tuple(i + 2) : undefined);
          break;
        case DrawOp.Rect:
          batch.rect(x, y, w, h, color, a);
          break;
        case DrawOp.Ring:
          batch.ring(x, y, w, h, color, a, b);
          break;
        case DrawOp.Gradient:
          batch.gradient(x, y, w, h, color, tuple(i + 9), c[i + 13] ?? 0);
          break;
        case DrawOp.Image:
          batch.image(resource(i), x, y, w, h, tuple(i + 9), color, c[i + 14] ?? 0, c[i + 15] ?? 0, c[i + 16] ?? 0);
          break;
        case DrawOp.Glyph:
          batch.glyph(
            present(fonts.get(resource(i)), 'glyph atlas'),
            x,
            y,
            x + w,
            y + h,
            tuple(i + 9),
            color,
            c[i + 14] ?? 0,
            c[i + 15] ?? 0,
          );
          break;
        case DrawOp.Glow:
          batch.glow(x, y, w, h, color, a, b, d, !!c[i + 12]);
          break;
        case DrawOp.Line:
          batch.line(x, y, w, h, a, color, b, d);
          break;
      }
    }
  } finally {
    batch.end();
  }
}
