import { UiBatch } from '../../src/gfx/batch.ts';
import { RecordingRenderer, type DrawFrame } from '../../src/platform/commands.ts';
import { DrawOp, DRAW_COMMAND_STRIDE } from '../../src/platform/draw-ops.ts';
import { RangeWriter, RangeReader } from '../../src/runtime/engine/ranges.ts';
import { Draw } from '../../src/runtime/engine/wire.ts';
import { present } from '../../src/present.ts';
import { nth } from './narrow.ts';

export function rangePixels() {
  const canvas = document.createElement('canvas');
  canvas.width = 120;
  canvas.height = 40;
  const gl = present(canvas.getContext('webgl', { antialias: false }), 'WebGL context');
  gl.disable(gl.DITHER);
  const batch = new UiBatch(gl);
  gl.viewport(0, 0, 120, 40);
  function pixels(frame: DrawFrame) {
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    batch.begin(120, 40, frame.time);
    const c = frame.commands;
    for (let at = 0; at < c.length; at += DRAW_COMMAND_STRIDE) {
      if (c[at] === DrawOp.Clip) batch.setClip([nth(c, at + 2), nth(c, at + 3), nth(c, at + 4), nth(c, at + 5)]);
      else if (c[at] === DrawOp.Rect)
        batch.rect(nth(c, at + 1), nth(c, at + 2), nth(c, at + 3), nth(c, at + 4), [
          nth(c, at + 5),
          nth(c, at + 6),
          nth(c, at + 7),
          nth(c, at + 8),
        ]);
      else throw new Error('Unexpected fixture command');
    }
    batch.end();
    const data = new Uint8Array(120 * 40 * 4);
    gl.readPixels(0, 0, 120, 40, gl.RGBA, gl.UNSIGNED_BYTE, data);
    if (gl.getError() !== gl.NO_ERROR) throw new Error('Invalid readback');
    return data;
  }
  const recording = new RecordingRenderer();
  const writer = new RangeWriter(7),
    reader = new RangeReader(7);
  const results = [];
  try {
    for (const green of [0, 1]) {
      recording.begin(120, 40, green);
      recording.setClip([1, 1, 118, 38]);
      recording.rect(0, 0, 40, 40, [1, 0, 0, 1]);
      recording.rect(40, 0, 40, 40, [0, green, 0, 1]);
      recording.rect(80, 0, 40, 40, [0, 0, 1, 1]);
      recording.end();
      const reference = pixels(recording.frame);
      const packet = writer.stage(recording.frame, 1, new Map());
      const serial = reader.accept(packet, new Map(), (frame) => {
        const actual = pixels(frame);
        if (
          !actual.every((v, i) => reference[i] === v) ||
          actual[0] !== 0 ||
          actual[(20 * 120 + 60) * 4 + 1] !== green * 255
        )
          throw new Error(
            'Range pixels diverged: ' +
              [
                actual.findIndex((v, i) => v !== reference[i]),
                actual[0],
                actual[(20 * 120 + 60) * 4 + 1],
                green,
                gl.getParameter(gl.SAMPLES),
              ],
          );
      });
      writer.acknowledge(serial);
      results.push([packet.length, Draw.runs(new DataView(packet.buffer), 0)]);
    }
    return results;
  } finally {
    batch.dispose();
  }
}
