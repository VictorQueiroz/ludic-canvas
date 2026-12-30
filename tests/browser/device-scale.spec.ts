import { test, expect } from '@playwright/test';

test.use({ deviceScaleFactor: 2 });
test('deviceScale matches the next frame without resizing managed or shared buffers', async ({ page }) => {
  await page.goto('/tests/browser/');
  await expect(page.getByRole('button', { name: 'Below', exact: true })).toBeVisible();
  const measurements = await page.evaluate(async () => {
    const { createUI } = (window as any).contract;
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
