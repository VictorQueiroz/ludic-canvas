import { control, test, expect } from '../controls.ts';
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
  for (const scale of [1, 1.25, 2]) {
    test.describe(backend + ' at ' + scale, () => {
      test.use({ deviceScaleFactor: scale });
      test('renders scoops, joined flares, gradients and clipped overhang', async ({ page }, info) => {
        test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto('/tests/browser/surfaces/?backend=' + backend);
        await expect(page.locator('output')).toHaveText(backend);
        const shot = async () =>
          decodeScreenshot(await page.screenshot({ clip: { x: 0, y: 0, width: 340, height: 160 }, scale: 'device' }));
        const { pixels, width, channels } = await shot();
        expect(width).toBe(340 * scale);
        const pixel = (x: number, y: number, c = 1) =>
          present(pixels[(Math.floor(y * scale) * width + Math.floor(x * scale)) * channels + c], 'pixels entry');
        expect(pixel(57, 33)).toBe(0);
        expect(pixel(65, 41)).toBeGreaterThan(70);
        expect(pixel(167, 41)).toBe(0);
        expect(pixel(116, 33)).toBeGreaterThan(220);
        expect(pixel(116, 79)).toBeLessThan(110);
        expect(pixel(52, 79)).toBeGreaterThan(50);
        expect(pixel(182, 79)).toBeGreaterThan(50);
        expect(pixel(48, 68)).toBe(0);
        expect(pixel(294, 33, 0)).toBeGreaterThan(110);
        expect(pixel(294, 120, 2)).toBeGreaterThan(110);
        expect(pixel(294, 76)).toBe(0);
        expect(pixel(250, 50, 0)).toBeGreaterThan(pixel(250, 100, 0));
        expect(pixel(250, 50, 2)).toBeLessThan(pixel(250, 100, 2));
        // A single adjoining border owns the arc, not the omitted straight segment.
        expect.soft(pixel(95, 150, 2)).toBeGreaterThan(180);
        expect.soft(pixel(175, 102, 2)).toBeGreaterThan(180);
        expect(pixel(101, 132, 2)).toBe(0);
        expect(pixel(140, 109, 2)).toBe(0);
        // The gradient spans the original 40..116 box, even with padded flare geometry.
        expect.soft(pixel(250, 43, 0)).toBeGreaterThan(238);
        expect.soft(pixel(250, 112, 2)).toBeGreaterThan(238);
        expect.soft(pixel(295, 34, 2)).toBe(0);
        expect.soft(pixel(295, 120, 0)).toBe(0);
        expect(pixel(50, 139)).toBeGreaterThan(50);
        expect(pixel(55, 139)).toBe(0);
        let softened = false;
        for (let y = Math.ceil(54 * scale); y < Math.floor(80 * scale); y++) {
          let peak = 0;
          for (let x = Math.floor(40 * scale); x < Math.ceil(60 * scale); x++) {
            const value = present(pixels[(y * width + x) * channels + 2], 'pixels entry');
            if (value > 0 && value < 140) softened = true;
            peak = Math.max(peak, value);
          }
          expect(peak).toBeGreaterThan(120);
        }
        expect(softened).toBe(true);
        await page.getByRole('button', { name: 'Remove right flare' }).click();
        await expect(page.locator('output')).toHaveText('Updated');
        const updated = await shot();
        const greenAt = (x: number) =>
          updated.pixels[(Math.floor(79 * scale) * width + Math.floor(x * scale)) * channels + 1];
        expect(greenAt(52)).toBeGreaterThan(50);
        expect(greenAt(182)).toBe(0);
        expect(errors).toEqual([]);
      });
    });
  }
}
