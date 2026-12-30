import { test, expect } from '@playwright/test';
import { renderedColors } from './rendered-pixels.ts';

test.skip(({ browserName }) => browserName !== 'chromium', 'Requires Chromium software WebGPU');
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
test('WebGPU paints batched primitives, clips, updates live images and releases the surface', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses the Chromium software adapter');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/tests/browser/webgpu/');
  await expect(page.locator('output')).toHaveText('WebGPU');
  const frame = () => page.evaluate(() => (window as any).gpuDemo.frame());
  await expect.poll(async () => (await frame()).drawCalls).toBeGreaterThan(1);
  const colors = await renderedColors(page, { x: 0, y: 0, width: 360, height: 100 }, [
    [255, 0, 0],
    [0, 0, 255],
    [0, 255, 0],
    [255, 0, 255],
    [255, 255, 255],
    [255, 255, 0],
  ]);
  expect(colors.counts[0]).toBeGreaterThan(6000);
  expect(colors.counts[1]).toBeGreaterThan(1800);
  expect(colors.counts[1]).toBeLessThanOrEqual(2000);
  expect(colors.counts[2]).toBe(10000);
  expect(colors.counts[3]).toBeGreaterThan(400);
  expect(colors.counts[4]).toBeGreaterThan(50);
  expect(colors.counts[5]).toBeGreaterThan(300);
  await page.evaluate(() => (window as any).gpuDemo.update());
  expect((await frame()).textureBytes).toBe(16 * 8 * 4);
  expect((await renderedColors(page, { x: 100, y: 0, width: 100, height: 100 }, [[0, 255, 255]])).counts[0]).toBe(
    10000,
  );
  await page.evaluate(() => (window as any).gpuDemo.invalidate());
  expect((await frame()).textureBytes).toBe(16 * 8 * 4);
  expect((await renderedColors(page, { x: 100, y: 0, width: 100, height: 100 }, [[0, 0, 255]])).counts[0]).toBe(10000);
  await page.evaluate(() => (window as any).gpuDemo.showScroll());
  await expect
    .poll(async () => {
      await frame();
      return page.evaluate(() => (window as any).gpuDemo.diagnostics());
    })
    .toMatchObject([
      { label: 'Canvas rows', presentation: 'canvas', tiles: 0, canvasReason: expect.stringContaining('WebGL') },
    ]);
  await page.evaluate(() => (window as any).gpuDemo.lose());
  await expect.poll(() => page.evaluate(() => (window as any).gpuDemo.losses())).toBe(1);
  expect(await frame()).toMatchObject({ contextLost: true, drawCalls: 0, textureBytes: 0 });
  expect(await page.evaluate(() => (window as any).gpuDemo.recreate())).toBe(true);
  expect((await renderedColors(page, { x: 0, y: 0, width: 360, height: 100 }, [[204, 136, 68]])).counts[0]).toBe(36000);
  expect(await page.evaluate(() => (window as any).gpuDemo.errors)).toEqual([]);
  expect(errors).toEqual([]);
});
