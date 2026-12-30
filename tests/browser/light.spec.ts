import { test, expect, type Page } from '@playwright/test';
import { decodeScreenshot } from './rendered-pixels.ts';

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
      test('clips inner light, feathers edges and follows the pointer after moving and leaving', async ({
        page,
      }, info) => {
        test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto('/tests/browser/light/?backend=' + backend);
        await expect(page.locator('output')).toHaveText(backend);
        const paint = async () => {
          await page.evaluate(() => (window as any).paintLight());
          const { pixels, width, channels } = decodeScreenshot(
            await page.screenshot({ clip: { x: 0, y: 0, width: 340, height: 160 }, scale: 'device' }),
          );
          return (x: number, y: number, c = 0) =>
            pixels[(Math.floor(y * scale) * width + Math.floor(x * scale)) * channels + c]!;
        };
        const pixel = await paint();
        expect(pixel(50, 46)).toBeGreaterThan(246);
        expect(pixel(60, 46)).toBeGreaterThan(175);
        expect(pixel(60, 46)).toBeLessThan(205);
        expect(pixel(82, 86)).toBeCloseTo(102, -1);
        expect(pixel(82, 109)).toBeLessThan(45);
        expect(pixel(82, 114, 1)).toBeGreaterThan(246);
        expect(pixel(126, 19, 1)).toBe(0);
        expect(pixel(154, 46, 1)).toBeGreaterThan(246);
        expect(pixel(205, 98, 1)).toBeCloseTo(128, -1);
        expect(pixel(280, 54)).toBeCloseTo(26, -1);
        await page.mouse.move(280, 54);
        expect((await paint())(280, 54)).toBeGreaterThan(246);
        await page.mouse.move(324, 54);
        const moved = await paint();
        expect(moved(324, 54)).toBeGreaterThan(246);
        expect(moved(280, 54)).toBeLessThan(32);
        expect(moved(331, 54)).toBe(0);
        await page.mouse.move(380, 54);
        expect((await paint())(324, 54)).toBeCloseTo(26, -1);
        expect(errors).toEqual([]);
      });
    });
  }
}

function sampleLight(page: Page) {
  return async (x: number, y: number) => {
    await page.evaluate(() => (window as any).paintLight());
    const { pixels, width, channels } = decodeScreenshot(
      await page.screenshot({ clip: { x: 0, y: 0, width: 340, height: 160 }, scale: 'css' }),
    );
    return pixels[(y * width + x) * channels]!;
  };
}

test('pointer lighting follows native fields without routing their gestures to the canvas', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
  await page.goto('/tests/browser/light/?backend=webgl1&editors');
  await expect(page.locator('output')).toHaveText('webgl1');
  const light = sampleLight(page);
  for (const [label, y] of [
    ['Name', 40],
    ['Notes', 90],
  ] as const) {
    const field = page.getByRole('textbox', { name: label });
    await expect(field).toBeVisible();
    await page.mouse.move(290, y);
    await page.mouse.move(313, y);
    expect(await light(313, y)).toBeGreaterThan(246);
    expect(await light(290, y)).toBeLessThan(90);
    await page.mouse.click(313, y);
    await expect(field).toBeFocused();
    await field.press('ControlOrMeta+a');
    expect(
      await field.evaluate((el: HTMLInputElement | HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]),
    ).toEqual([0, 3]);
  }
  expect(await page.evaluate(() => (window as any).canvasMoves())).toBe(0);
  await page.mouse.move(390, 90);
  expect(await light(313, 90)).toBeCloseTo(26, -1);
});

test('selection capture moves the light without dispatching a canvas drag', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
  await page.goto('/tests/browser/light/?backend=webgl1&selectable');
  await expect(page.locator('output')).toHaveText('webgl1');
  const light = sampleLight(page);
  const moves = () => page.evaluate(() => (window as any).canvasMoves());
  await page.mouse.move(236, 24);
  const before = await moves();
  await page.mouse.down();
  await page.mouse.move(312, 84);
  await expect.poll(() => page.evaluate(() => (window as any).selected())).toBe('Select me');
  expect(await light(312, 84)).toBeGreaterThan(246);
  await page.mouse.move(265, 84);
  expect(await light(265, 84)).toBeGreaterThan(246);
  expect(await light(312, 84)).toBeLessThan(32);
  await page.mouse.up();
  expect(await light(265, 84)).toBeGreaterThan(246);
  expect(await moves()).toBe(before);
  await page.mouse.move(304, 84);
  expect(await light(304, 84)).toBeGreaterThan(246);
  await page.mouse.move(390, 84);
  expect(await light(304, 84)).toBeCloseTo(26, -1);
});
