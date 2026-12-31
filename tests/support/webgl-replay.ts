import { UiBatch } from '../../src/gfx/batch.ts';
import { Font } from '../../src/gfx/font.ts';
import { createTexture } from '../../src/gfx/gl.ts';
import { FlatReplay } from '../../src/gfx/flat-replay.ts';
import { RecordingRenderer } from '../../src/platform/commands.ts';
import type { RenderContext } from '../../src/platform/contracts.ts';
import { RangeWriter } from '../../src/runtime/engine/ranges.ts';
import { Draw } from '../../src/runtime/engine/wire.ts';

export async function webglReplay(name: 'webgl' | 'webgl2', extensions: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 48;
  const gl = canvas.getContext(name, { antialias: false }) as WebGLRenderingContext;
  const loss = gl.getExtension('WEBGL_lose_context');
  const get = gl.getExtension.bind(gl);
  if (!extensions)
    gl.getExtension = new Proxy(get, {
      apply(target, self, args: [name: string]) {
        if (['ANGLE_instanced_arrays', 'OES_vertex_array_object'].includes(args[0])) return null;
        const extension: unknown = Reflect.apply(target, self, args);
        return extension;
      },
    });
  const writer = new RangeWriter(1),
    replay = new FlatReplay(1);
  const results = [];
  const pixels = () => {
    const data = new Uint8Array(96 * 48 * 4);
    gl.readPixels(0, 0, 96, 48, gl.RGBA, gl.UNSIGNED_BYTE, data);
    if (gl.getError() !== gl.NO_ERROR) throw new Error('Replay readback failed');
    return data;
  };
  for (let epoch = 0; epoch < (loss ? 2 : 1); epoch++) {
    const batch = new UiBatch(gl),
      renderer = new RecordingRenderer();
    const tile = { width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) };
    const atlas = createTexture(gl, tile),
      image = createTexture(gl, tile);
    const font = new Font(
      'default',
      0,
      {
        atlas: { width: 1, height: 1, size: 1, distanceRange: 1 },
        metrics: { emSize: 1, lineHeight: 1, ascender: -0.8, descender: 0.2 },
        glyphs: [
          { unicode: 32, advance: 0.6 },
          {
            unicode: 63,
            advance: 0.6,
            planeBounds: { left: 0, top: -0.8, right: 0.6, bottom: 0.2 },
            atlasBounds: { left: 0, top: 0, right: 1, bottom: 1 },
          },
        ],
      },
      atlas,
    );
    batch.setFonts([font]);
    const ids = new Map([
        [atlas, 1],
        [image, 2],
      ]),
      resources = new Map([
        [1, atlas],
        [2, image],
      ]);
    gl.viewport(0, 0, 96, 48);
    try {
      for (let tick = 0; tick < 3; tick++) {
        tile.data[1] = tick * 80;
        createTexture(gl, tile, { into: image.handle });
        function scene(out: RenderContext) {
          out.begin(96, 48, tick);
          out.setClip([3, 2, 90, 44]);
          out.rect(0, 0, 96, 48, [0, 0, 0.5, 0.5]);
          out.rect(10 + tick, 8, 16, 20, [0.5, 0, 0, 0.5], 2);
          out.image(image, 30, 5, 30, 30, [0, 0, 1, 1], [1, 1, 1, 1]);
          out.glyph(font, 64, 8, 86, 32, [0, 0, 1, 1], [0, 1, 0, 1], 2);
          out.setClip(undefined);
          out.end();
        }
        gl.clear(gl.COLOR_BUFFER_BIT);
        scene(batch);
        const reference = pixels();
        scene(renderer);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const start = performance.now();
        const packet = writer.stage(renderer.frame, epoch, ids);
        const serial = replay.submit(packet, resources, new Map([[atlas, font]]), batch);
        const cpu = performance.now() - start;
        const actual = pixels();
        if (
          !actual.every((v, i) => reference[i] === v) ||
          actual[3] ||
          !actual[(24 * 96 + 72) * 4 + 1] ||
          actual[(24 * 96 + 45) * 4 + 1] !== tick * 80
        )
          throw new Error('Replay divergence');
        if (!writer.acknowledge(serial)) throw new Error('Stale ack');
        const base = Draw.base(new DataView(packet.buffer), 0);
        if (!!base !== !!tick) throw new Error('Lost full-repaint boundary');
        results.push({ epoch, tick, cpu, bytes: packet.length, calls: batch.drawCalls, uploads: tick ? 1 : 3 });
      }
    } finally {
      batch.dispose();
      gl.deleteTexture(atlas.handle);
      gl.deleteTexture(image.handle);
    }
    if (!epoch && loss) {
      await new Promise<void>((resolve) => {
        canvas.addEventListener(
          'webglcontextlost',
          (event) => {
            event.preventDefault();
            replay.invalidate();
            writer.recover();
            setTimeout(() => loss.restoreContext(), 0);
          },
          { once: true },
        );
        canvas.addEventListener('webglcontextrestored', () => resolve(), { once: true });
        loss.loseContext();
      });
    }
  }
  return results;
}
