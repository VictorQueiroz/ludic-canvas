import { test, expect } from '@playwright/test';
import { decodeScreenshot } from './rendered-pixels.ts';
import { present } from '../../src/present.ts';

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
      test('bounds subpixel arc and full-ring opacity by device stroke width', async ({ page }, info) => {
        test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
        await page.goto('/tests/browser/progress/?thin&backend=' + backend);
        await expect(page.locator('output')).toHaveText(backend);
        const { pixels, width, channels } = decodeScreenshot(
          await page.screenshot({ clip: { x: 0, y: 0, width: 160, height: 32 }, scale: 'device' }),
        );
        for (const [i, stroke] of [0.25, 0.25, 0.01, 0.01, 0.25].entries()) {
          let peak = 0;
          for (let y = 0; y < 32 * scale; y++)
            for (let x = i * 32 * scale; x < (i + 1) * 32 * scale; x++)
              peak = Math.max(peak, present(pixels[(y * width + x) * channels], 'pixels entry'));
          expect.soft(peak, 'ring ' + i).toBeLessThanOrEqual(255 * stroke * scale + 2);
          expect.soft(peak, 'ring ' + i).toBeGreaterThanOrEqual(255 * stroke * scale - 2);
        }
      });
      test('composites each translucent track and arc once, including both caps', async ({ page }, info) => {
        test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
        await page.goto('/tests/browser/progress/?backend=' + backend);
        await expect(page.locator('output')).toHaveText(backend);
        const { pixels, width, channels } = decodeScreenshot(
          await page.screenshot({ clip: { x: 0, y: 0, width: 160, height: 32 }, scale: 'device' }),
        );
        expect(width).toBe(160 * scale);
        const red = (index: number, x: number, y: number) =>
          present(
            pixels[(Math.floor(y * scale) * width + Math.floor((32 * index + x) * scale)) * channels],
            'pixels entry',
          );
        for (const [i, sweep, expected] of [
          [0, 360, 64],
          [1, 90, 128],
          [2, 270, 128],
          [3, 270, 128],
          [4, 360, 128],
        ] as const) {
          const samples = [];
          for (let angle = 0; angle <= sweep; angle += 5) {
            const a = (angle * Math.PI) / 180;
            samples.push(red(i, 16 + 14 * Math.sin(a), 16 - 14 * Math.cos(a)));
          }
          expect.soft(Math.max(...samples)).toBeLessThanOrEqual(expected + 2);
          expect.soft(Math.min(...samples)).toBeGreaterThanOrEqual(expected - 2);
          expect(red(i, 16, 16)).toBe(0);
        }
        expect(red(1, 15.2, 2)).toBeGreaterThan(100);
        expect(red(1, 30, 16.8)).toBeGreaterThan(100);
        expect(red(1, 16, 30)).toBe(0);
        expect(red(2, 6, 6)).toBe(0);
      });
    });
  }
}
