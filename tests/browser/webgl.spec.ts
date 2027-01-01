import { control, test, expect } from '../controls.ts';
import { present } from '../../src/present.ts';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/browser/');
  await expect(control(page, 'button', { name: 'Below', exact: true })).toBeVisible();
});

test('auto chooses WebGL 2 on a fresh canvas and reuses an existing WebGL 1 canvas', async ({ page }) => {
  const actual = await page.evaluate(async () => {
    const { createUI } = window.contract;
    const supported = Boolean(document.createElement('canvas').getContext('webgl2'));
    const result = [];
    for (const renderer of ['auto', 'webgl1'] as const) {
      const canvas = document.createElement('canvas');
      document.body.appendChild(canvas);
      const ui = await createUI({ canvas, renderer, autoStart: false });
      result.push(!!canvas.getContext('webgl2'));
      ui.destroy();
      const next = await createUI({ canvas, renderer: 'auto', autoStart: false });
      result.push(!!canvas.getContext('webgl2'));
      next.destroy();
      canvas.remove();
    }
    return { supported, result };
  });
  expect(actual.result).toEqual([actual.supported, actual.supported, false, false]);
});

test('shared WebGL 2 paints over engine state without stealing its VAO or unpack buffer', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    canvas.style.cssText = 'width:320px;height:240px';
    document.body.appendChild(canvas);
    const gl = canvas.getContext('webgl2', { antialias: false });
    if (!gl) {
      canvas.remove();
      return null;
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const element = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, element);
    const pbo = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, pbo);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 8);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 2000);
    const { createUI, renderInto } = window.contract;
    const root = await createUI({ canvas, context: gl, autoStart: false });
    renderInto(root);
    for (let i = 0; i < 60; i++) {
      await new Promise(requestAnimationFrame);
      if (root.frame().drawCalls > 0) break;
    }
    const sampler = gl.createSampler();
    gl.bindSampler(1, sampler);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.drawBuffers([gl.NONE]);
    root.frame();
    const pixel = new Uint8Array(4);
    gl.readPixels(310, 10, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    const text = new Uint8Array(240 * 90 * 4);
    gl.readPixels(10, 150, 240, 90, gl.RGBA, gl.UNSIGNED_BYTE, text);
    root.destroy();
    canvas.remove();
    const skip: unknown = gl.getParameter(gl.UNPACK_SKIP_PIXELS);
    const row: unknown = gl.getParameter(gl.UNPACK_ROW_LENGTH);
    return {
      pixel: [...pixel],
      text: text.some((value, index) => index % 4 === 0 && value > 100),
      vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING) === vao,
      element: gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING) === element,
      unpack: gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING) === pbo,
      skip,
      row,
      error: gl.getError(),
    };
  });
  test.skip(result === null, 'WebGL 2 not available on this device');
  expect(result).toEqual({
    pixel: [16, 32, 48, 255],
    text: true,
    vao: true,
    element: true,
    unpack: true,
    skip: 8,
    row: 2000,
    error: 0,
  });
});

for (const backend of ['webgl', 'webgl2'] as const) {
  test(`${backend} large borders match the same border drawn whole`, async ({ page }) => {
    const result = await page.evaluate(async (backend) => {
      const { UiBatch } = await import('../../src/gfx/batch.ts');
      const canvas = document.createElement('canvas');
      canvas.width = 200;
      canvas.height = 160;
      const gl = canvas.getContext(backend, { antialias: false }) as WebGLRenderingContext | null;
      if (!gl) return null;
      const batch = new UiBatch(gl);
      const read = () => {
        const pixels = new Uint8Array(200 * 160 * 4);
        gl.readPixels(0, 0, 200, 160, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return pixels;
      };
      const results = [];
      for (const [x, y, w, h, radius, width] of [
        [10, 10, 180, 140, 0, 1],
        [10, 11, 177, 139, 16, 4],
        [10.3, 9.6, 178.5, 139.2, 12, 1],
        [10.5, 10.25, 177, 141, 24, 6],
        [12.7, 8.1, 170.3, 143.9, 3, 9.5],
        // Too little would be left out: this one is drawn whole.
        [20, 20, 40, 30, 4, 2],
      ] as const) {
        const color = [0.5, 0.25, 0, 0.5] as const;
        gl.clear(gl.COLOR_BUFFER_BIT);
        batch.begin(200, 160, 0);
        batch.ring(x, y, w, h, color, radius, width);
        batch.end();
        const quads = batch.submittedQuads;
        const actual = read();
        // The distance of each pixel's center from the rounded box, as the shader computes it.
        let difference = 0;
        for (let row = 0; row < 160; row++)
          for (let column = 0; column < 200; column++) {
            const qx = Math.abs(column + 0.5 - x - w / 2) - w / 2 + radius;
            const qy = Math.abs(159.5 - row - y - h / 2) - h / 2 + radius;
            const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
            const coverage = Math.min(Math.max(Math.min(0.5 - d, 0.5 + d + width), 0), 1);
            const red = actual[(row * 200 + column) * 4] ?? NaN;
            difference = Math.max(difference, Math.abs(red - 127.5 * coverage));
          }
        results.push({ quads, difference, whole: [x, y, w, h].every(Number.isInteger) });
      }
      batch.dispose();
      return results;
    }, backend);
    test.skip(!result, 'WebGL unavailable');
    const drawn = present(result, 'result');
    expect(drawn.map(({ quads }) => quads)).toEqual([4, 4, 4, 4, 4, 1]);
    // A rasterizer may move fractional corners to its own grid of at least 1/16 pixel.
    for (const { difference, whole } of drawn) expect(difference).toBeLessThanOrEqual(whole ? 1 : 127.5 / 16);
  });
  test(`${backend} instanced rectangles match indexed pixels and isolate shared attribute divisors`, async ({
    page,
  }) => {
    const result = await page.evaluate(async (backend) => {
      const { UiBatch } = await import('../../src/gfx/batch.ts');
      const { rectsOneByOne } = await import('../../src/platform/commands.ts');
      const { vertexArrays, isWebGL2 } = await import('../../src/gfx/webgl.ts');
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 96;
      const gl = canvas.getContext(backend, { antialias: false }) as WebGLRenderingContext | null;
      if (!gl) return null;
      const arrays = vertexArrays(gl);
      const core = isWebGL2(gl) ? gl : undefined;
      const angle = core ? undefined : gl.getExtension('ANGLE_instanced_arrays');
      if (!arrays) return null;
      // WebGL 2 has core instancing; WebGL 1 needs the extension.
      const instancing = core
        ? { key: core.VERTEX_ATTRIB_ARRAY_DIVISOR, set: core.vertexAttribDivisor.bind(core) }
        : angle && { key: angle.VERTEX_ATTRIB_ARRAY_DIVISOR_ANGLE, set: angle.vertexAttribDivisorANGLE.bind(angle) };
      if (!instancing) return null;
      const vao = arrays.create();
      arrays.bind(vao);
      const indices = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
      instancing.set(1, 3);
      const batch = new UiBatch(gl);
      const count = 256;
      const run = {
        count,
        x: Float32Array.from({ length: count }, (_, i) => (i % 16) * 5 - 1.25),
        y: Float32Array.from({ length: count }, (_, i) => Math.floor(i / 16) * 3 - 0.5),
        width: new Float32Array(count).fill(6.5),
        height: new Float32Array(count).fill(4.25),
        colorIndex: Uint8Array.from({ length: count }, (_, i) => i % 2),
        colors: [
          [0.5, 0, 0, 0.5],
          [0, 0.75, 0, 0.75],
        ] as const,
        scale: 2,
        originX: 0,
        originY: 0,
        right: 80,
        bottom: 48,
        radius: 2.25,
      };
      const paint = (fast: boolean) => {
        gl.clear(gl.COLOR_BUFFER_BIT);
        batch.begin(160, 96, 0);
        batch.setClip([5, 6, 150, 84]);
        batch.rect(0, 0, 160, 96, [0, 0, 1, 1]);
        if (fast) batch.rects(run);
        else rectsOneByOne(batch, run);
        batch.rect(50, 30, 40, 24, [1, 1, 1, 1], 4);
        batch.end();
        const pixels = new Uint8Array(160 * 96 * 4);
        gl.readPixels(0, 0, 160, 96, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return pixels;
      };
      const deltas = [];
      for (const radius of [0, 2.25]) {
        run.radius = radius;
        const expected = paint(false);
        const actual = paint(true);
        deltas.push(actual.reduce((max, v, i) => Math.max(max, Math.abs(v - (expected[i] ?? NaN))), 0));
      }
      const pixels = paint(true);
      batch.dispose();
      const divisor: unknown = gl.getVertexAttrib(1, instancing.key);
      return {
        deltas,
        calls: batch.drawCalls,
        quads: batch.submittedQuads,
        corners: pixels[3],
        center: [...pixels.slice((160 * 48 + 70) * 4, (160 * 48 + 71) * 4)],
        fill: pixels[(160 * 48 + 12) * 4 + 1],
        vao: arrays.current() === vao,
        element: gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING) === indices,
        divisor,
        error: gl.getError(),
      };
    }, backend);
    test.skip(!result, 'WebGL instancing with vertex arrays unavailable');
    expect(result).toMatchObject({
      calls: 3,
      quads: 258,
      corners: 0,
      center: [255, 255, 255, 255],
      vao: true,
      element: true,
      divisor: 3,
      error: 0,
    });
    expect(present(result, 'result').fill).toBeGreaterThan(0);
    expect(Math.max(...present(result, 'result').deltas)).toBeLessThanOrEqual(1);
  });
}
