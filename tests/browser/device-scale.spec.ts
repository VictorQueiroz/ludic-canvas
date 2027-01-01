import { control, test, expect } from '../controls.ts';

test.use({ deviceScaleFactor: 2 });
test('deviceScale matches the next frame without resizing managed or shared buffers', async ({ page }) => {
  await page.goto('/tests/browser/');
  await expect(control(page, 'button', { name: 'Below', exact: true })).toBeVisible();
  const measurements = await page.evaluate(async () => {
    const { createUI } = window.contract;
    const results = [];
    for (const managed of [true, false]) {
      const canvas = document.createElement('canvas');
      document.body.appendChild(canvas);
      canvas.width = 402;
      canvas.style.cssText = 'width:201px;height:100px';
      const ui = await createUI({ canvas, manageCanvasSize: managed, maxDpr: 1.5, autoStart: false });
      const sample = () => [ui.deviceScale, canvas.width, ui.frame().dpr];
      results.push(sample());
      canvas.style.width = '100px';
      if (!managed) canvas.width = 125;
      results.push(sample());
      canvas.style.width = '0px';
      results.push([ui.deviceScale, ui.frame().dpr]);
      ui.destroy();
      canvas.remove();
    }
    return results;
  });
  expect(measurements).toEqual([
    [302 / 201, 402, 302 / 201],
    [1.5, 302, 1.5],
    [1, 1],
    [2, 402, 2],
    [1.25, 125, 1.25],
    [1, 1],
  ]);
});

test('a managed backing cap uses one scale and leaves CSS hits at the painted corner', async ({ page }) => {
  await page.goto('/tests/browser/');
  await expect(control(page, 'button', { name: 'Below', exact: true })).toBeVisible();
  const results = await page.evaluate(async () => {
    const { createUI, renderCorner } = window.contract;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;left:5px;top:8px';
    document.body.appendChild(canvas);
    const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true });
    if (!gl) throw new Error('Missing webgl context');
    const ui = await createUI({
      canvas,
      context: gl,
      manageCanvasSize: true,
      autoStart: false,
      maxBackingDimension: 80,
    });
    await renderCorner(ui);
    const samples = [];
    for (const [width, height] of [
      [2048, 9],
      [9, 2048],
      [35, 32],
    ] as const) {
      canvas.style.width = width + 'px';
      canvas.style.height = height + 'px';
      const predicted = ui.deviceScale;
      const info = ui.frame();
      const pixel = new Uint8Array(4);
      gl.readPixels(canvas.width - 1, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      // A one-pixel strip is antialiased. Require a visible, premultiplied red sample.
      const red = (pixel[0] ?? NaN) >= 128 && pixel[0] === pixel[3] && pixel[1] === 0 && pixel[2] === 0;
      samples.push([
        predicted,
        info.dpr,
        info.width,
        info.height,
        info.cssWidth,
        info.cssHeight,
        ui.isPointerOverUI({ clientX: 5 + width - 3, clientY: 8 + height - 3 }),
        ui.isPointerOverUI({ x: 1, y: 1 }),
        red,
      ]);
    }
    ui.destroy();
    canvas.remove();
    return samples;
  });
  const scale = 80 / 2048;
  expect(results).toEqual([
    [scale, scale, 80, 1, 2048, 9, true, false, true],
    [scale, scale, 1, 80, 9, 2048, true, false, true],
    [2, 2, 70, 64, 35, 32, true, true, true],
  ]);
});

test('a device limit can lower the requested cap but never resizes an external backing', async ({ page }) => {
  await page.goto('/tests/browser/');
  await expect(control(page, 'button', { name: 'Below', exact: true })).toBeVisible();
  const results = await page.evaluate(async () => {
    const { createUI } = window.contract;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:300px;height:400px';
    document.body.appendChild(canvas);
    const gl = canvas.getContext('webgl');
    if (!gl) throw new Error('Missing webgl context');
    const get: (key: number) => unknown = gl.getParameter.bind(gl);
    gl.getParameter = (key) => (key === gl.MAX_VIEWPORT_DIMS ? new Int32Array([240, 180]) : get(key));
    for (const invalid of [0, -1, 0.5, NaN, Infinity]) {
      try {
        const invalidRoot = await createUI({ canvas, maxBackingDimension: invalid, autoStart: false });
        invalidRoot.destroy();
        throw new Error('Accepted invalid size');
      } catch (error) {
        if (!String(error).includes('maxBackingDimension')) throw error;
      }
    }
    const samples = [];
    for (const managed of [false, true]) {
      canvas.width = 610;
      canvas.height = 341;
      const ui = await createUI({
        canvas,
        context: gl,
        manageCanvasSize: managed,
        autoStart: false,
        maxBackingDimension: 256,
      });
      const predicted = ui.deviceScale;
      const before = canvas.width;
      const info = ui.frame();
      samples.push([predicted, before, info.dpr, canvas.width, canvas.height]);
      ui.destroy();
    }
    canvas.remove();
    return samples;
  });
  expect(results).toEqual([
    [610 / 300, 610, 610 / 300, 610, 341],
    [180 / 400, 610, 180 / 400, 135, 180],
  ]);
});
