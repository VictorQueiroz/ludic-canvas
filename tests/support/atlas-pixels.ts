import { Font, FontBook, type AtlasJson } from '../../src/gfx/font.ts';
import { UiBatch } from '../../src/gfx/batch.ts';
import { createTexture } from '../../src/gfx/gl.ts';

export async function atlasPixels() {
  const metrics: AtlasJson = await (await fetch('/assets/default-font.json')).json();
  const image = new Image();
  image.src = '/assets/default-font.png';
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 240;
  canvas.height = 80;
  const gl = canvas.getContext('webgl', { antialias: false })!;
  const book = new FontBook();
  const style = { font: 'ui', size: 24 };
  let uploads = 0;
  const upload = () => {
    uploads++;
    return new Font('ui', 0, metrics, createTexture(gl, image));
  };
  book.add(upload());
  let batch = new UiBatch(gl);
  function draw(text: string, dpr: number) {
    const run = book.shape(text, style);
    gl.viewport(0, 0, 240, 80);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    batch.setFonts(book.all());
    batch.begin(240, 80, 0);
    batch.rect(0, 0, 20, 30, [1, 0, 0, 1]);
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
    batch.rect(8, 20, 40, 1, [0, 1, 0, 1]);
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
