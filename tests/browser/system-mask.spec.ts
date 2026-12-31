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
  test('a missing paragraph uses the system mask coverage and tint on ' + backend, async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
    await page.goto('/tests/browser/system-mask/?backend=' + backend);
    const out = page.locator('output');
    await expect(out).toContainText('bounds');
    const report: unknown = JSON.parse(await out.innerText());
    expect(report).toMatchObject({ missing: [937], colored: 0, truncated: true, lines: 2 });
    const { pixels, width, channels } = decodeScreenshot(
      await page.screenshot({ clip: { x: 0, y: 0, width: 160, height: 160 }, scale: 'css' }),
    );
    const xs: number[] = [],
      ys: number[] = [];
    let stray = 0;
    for (let i = 0; i < pixels.length; i += channels) {
      const x = (i / channels) % width,
        y = Math.floor(i / channels / width);
      if (present(pixels[i], 'pixels entry') > 3 || present(pixels[i + 2], 'pixels entry') > 3) stray++;
      if (present(pixels[i + 1], 'pixels entry') < 128) continue;
      xs.push(x);
      ys.push(y);
    }
    expect(stray).toBe(0);
    expect(ys.filter((y) => y >= 20 && y < 68).length).toBeGreaterThan(100);
    expect(ys.filter((y) => y >= 68 && y < 116).length).toBeGreaterThan(100);
    const reported =
      typeof report === 'object' && report && 'bounds' in report && Array.isArray(report.bounds) ? report.bounds : [];
    expect(reported).toHaveLength(4);
    const bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    bounds.forEach((v, i) => expect(Math.abs(v - Number(reported[i]))).toBeLessThanOrEqual(2));
  });
}
