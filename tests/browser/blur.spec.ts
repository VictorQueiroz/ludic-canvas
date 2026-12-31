import { test, expect } from '@playwright/test';
import { decodeScreenshot } from './rendered-pixels.ts';
import { present } from '../../src/present.ts';

test.skip(({ browserName }) => browserName !== 'chromium', 'Uses Chromium software adapters');
test.use({
  launchOptions: {
    args: [
      '--enable-unsafe-webgpu',
      '--use-angle=swiftshader',
      '--use-vulkan=swiftshader',
      '--enable-features=Vulkan',
      '--ignore-gpu-blocklist',
    ],
  },
});
for (const backend of ['webgl1', 'webgl2', 'webgpu']) {
  for (const scale of [1, 2]) {
    test.describe(backend + ' at ' + scale, () => {
      test.use({ deviceScaleFactor: scale });
      test('blurs earlier pixels in paint order, respects clips and reuses a resized root', async ({ page }, info) => {
        test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto('/tests/browser/blur/?backend=' + backend);
        await expect(page.locator('output')).toHaveText(backend);
        const shot = async () => {
          const { pixels, width, channels } = decodeScreenshot(
            await page.screenshot({ clip: { x: 0, y: 0, width: 340, height: 160 }, scale: 'device' }),
          );
          return (x: number, y: number, c = 0) =>
            present(pixels[(Math.floor(y * scale) * width + Math.floor(x * scale)) * channels + c], 'pixels entry');
        };
        const pixel = await shot();
        expect(pixel(70, 55)).toBeGreaterThan(55);
        expect(pixel(70, 55)).toBeLessThan(126);
        expect(pixel(74, 55)).toBeGreaterThan(129);
        expect(pixel(74, 55)).toBeLessThan(210);
        expect(pixel(70, 12)).toBe(0);
        expect(pixel(74, 12)).toBe(255);
        expect(pixel(71, 26)).toBeGreaterThan(245);
        expect(pixel(71, 26, 1)).toBeLessThan(10);
        // A light immediately following the capture must get its own
        // uniforms. A later progress arc must not sample either texture.
        expect(pixel(72, 39, 1)).toBeGreaterThan(240);
        expect(pixel(72, 39, 0)).toBeLessThan(12);
        expect(pixel(142, 44, 0)).toBeGreaterThan(245);
        expect(pixel(142, 44, 1)).toBeLessThan(10);
        expect(pixel(114, 44, 1)).toBeGreaterThan(245);
        expect(pixel(201, 41)).toBe(0);
        expect(pixel(240, 68)).toBeCloseTo(64, -1);
        expect(pixel(240, 68, 2)).toBeGreaterThan(40);
        expect(pixel(240, 68, 2)).toBeLessThan(100);
        expect(pixel(240, 71, 2)).toBeGreaterThan(90);
        expect(pixel(240, 71, 2)).toBeLessThan(155);
        expect(pixel(296, 68, 2)).toBe(0);
        await page.evaluate(() => window.updateScene());
        await expect(page.locator('output')).toHaveText('Updated');
        const after = await shot();
        expect(after(70, 55)).toBeGreaterThan(129);
        expect(after(70, 55)).toBeLessThan(210);
        expect(after(74, 55)).toBeLessThan(126);
        expect(errors).toEqual([]);
      });
    });
  }
}
test('shared WebGL contexts keep the background and skip backdrop sampling', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
  await page.goto('/tests/browser/blur/?backend=webgl1&shared');
  await expect(page.locator('output')).toHaveText('webgl1');
  const { pixels, width, channels } = decodeScreenshot(
    await page.screenshot({ clip: { x: 0, y: 0, width: 340, height: 160 }, scale: 'css' }),
  );
  expect(pixels[(55 * width + 70) * channels]).toBe(0);
  expect(pixels[(55 * width + 74) * channels]).toBe(255);
});
