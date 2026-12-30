import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/browser/');
  await expect(page.getByRole('button', { name: 'Below', exact: true })).toBeVisible();
});

test('auto chooses WebGL 2 on a fresh canvas and reuses an existing WebGL 1 canvas', async ({ page }) => {
  const actual = await page.evaluate(async () => {
    const { createUI } = (window as any).contract;
    const supported = Boolean(document.createElement('canvas').getContext('webgl2'));
    const result = [];
    for (const renderer of ['auto', 'webgl1']) {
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
    const { createUI, renderInto } = (window as any).contract;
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
    return {
      pixel: [...pixel],
      text: text.some((value, index) => index % 4 === 0 && value > 100),
      vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING) === vao,
      element: gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING) === element,
      unpack: gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING) === pbo,
      skip: gl.getParameter(gl.UNPACK_SKIP_PIXELS),
      row: gl.getParameter(gl.UNPACK_ROW_LENGTH),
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
