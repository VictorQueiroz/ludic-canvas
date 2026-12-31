import { Font, FontBook, validateFontMetrics } from '../../src/gfx/font.ts';
import { UiBatch } from '../../src/gfx/batch.ts';
import { createTexture } from '../../src/gfx/gl.ts';
import { present } from '../../src/present.ts';
import { nth } from './narrow.ts';

export async function atlasPixels() {
  const metrics = validateFontMetrics(await (await fetch('/assets/default-font.json')).json());
  const image = new Image();
  image.src = '/assets/default-font.png';
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 240;
  canvas.height = 80;
  const gl = present(canvas.getContext('webgl', { antialias: false }), 'WebGL context');
  const book = new FontBook();
  const style = { font: 'ui', size: 24 };
  let uploads = 0;
  const upload = () => {
    uploads++;
    return new Font('ui', 0, metrics, createTexture(gl, image));
  };
  book.add(upload());
  let batch = new UiBatch(gl);
  function draw(text: string, dpr: number, bare = false) {
    const run = book.shape(text, style);
    gl.viewport(0, 0, 240, 80);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    batch.setFonts(book.all());
    batch.begin(240, 80, 0);
    if (!bare) batch.rect(0, 0, 20, 30, [1, 0, 0, 1]);
    for (const g of run.glyphs) {
      const f = book.get(g.font);
      batch.glyph(
        f,
        g.x0 * dpr,
        g.y0 * dpr,
        g.x1 * dpr,
        g.y1 * dpr,
        g.uv,
        [1, 1, 1, 1],
        Math.max(1, (f.distanceRange * style.size * dpr) / f.atlasEm),
      );
    }

    if (!bare) batch.rect(8, 20, 40, 1, [0, 1, 0, 1]);
    batch.end();
    const rgba = new Uint8Array(240 * 80 * 4);
    gl.readPixels(0, 0, 240, 80, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    if (gl.getError() !== gl.NO_ERROR || !rgba.some((v, i) => i % 4 === 2 && v > 0) || batch.drawCalls !== 1)
      throw new Error('Expected one ordered draw with glyph coverage');
    return { rgba, run };
  }
  const same = (a: Uint8Array, b: Uint8Array) => a.every((v, i) => v === b[i]);
  try {
    const cold = draw('AB', 1),
      warm = draw('AB', 1),
      edited = draw('BA', 1),
      scaled = draw('AB', 2);
    // Independent oracle: sample glyph-only coverage at overlaps. The
    // opaque decoration must win over ink, and ink over selection.
    const ink = draw('AB', 1, true).rgba;
    let overInk = false,
      overSelection = false;
    for (let y = 0; y < 30; y++)
      for (let x = 0; x < 48; x++) {
        const i = ((79 - y) * 240 + x) * 4;
        if (y === 20 && x >= 8) {
          if (nth(ink, i + 3) > 128) overInk = true;
          if (cold.rgba[i] !== 0 || cold.rgba[i + 1] !== 255 || cold.rgba[i + 2] !== 0 || cold.rgba[i + 3] !== 255)
            throw new Error('Decoration under ink');
        } else if (x < 20 && nth(ink, i + 3) > 128) {
          overSelection = true;
          if (cold.rgba[i + 2] !== ink[i + 2] || cold.rgba[i + 3] !== 255) throw new Error('Selection over ink');
        }
      }
    if (!overInk || !overSelection) throw new Error('No overlapping coverage');
    if (
      cold.run !== warm.run ||
      !same(cold.rgba, warm.rgba) ||
      uploads !== 1 ||
      cold.run.width !== edited.run.width ||
      same(edited.rgba, cold.rgba) ||
      same(scaled.rgba, cold.rgba)
    )
      throw new Error('Unexpected retained pixels');
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) {
      const restored = new Promise<void>((resolve) => {
        canvas.addEventListener(
          'webglcontextlost',
          (e) => {
            e.preventDefault();
            setTimeout(() => ext.restoreContext(), 0);
          },
          { once: true },
        );
        canvas.addEventListener('webglcontextrestored', () => resolve(), { once: true });
      });
      ext.loseContext();
      await restored;
      batch = new UiBatch(gl);
      book.replace(upload());
      const next = draw('AB', 1);
      if (next.run === cold.run || !same(cold.rgba, next.rgba)) throw new Error('Stale restored atlas');
    }
    return { restored: !!ext, uploads, bytes: book.get('ui').texture.bytes };
  } finally {
    batch.dispose();
    gl.deleteTexture(book.get('ui').texture.handle as WebGLTexture);
  }
}
