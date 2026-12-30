import { expect, test, type Page } from '@playwright/test';
import type { MotionCompositor } from '../../src/browser/motion-compositor.ts';

declare global {
  interface Window {
    player: MotionCompositor;
  }
}

function pixel(page: Page, x: number) {
  return page.evaluate((x) => {
    const src = document.querySelector('canvas')!;
    const out = document.createElement('canvas').getContext('2d')!;
    out.drawImage(src, 0, 0, 120, 60);
    return [...out.getImageData(x, 30, 1, 1).data];
  }, x);
}

for (const threaded of [false, true]) {
  test(`motion compositor seeks, resizes and plays (${threaded ? 'worker' : 'local'})`, async ({ page }) => {
    if (!threaded) await page.addInitScript(() => Object.defineProperty(window, 'Worker', { value: undefined }));
    await page.goto('/tests/browser/motion/');
    await page.waitForFunction(() => window.player !== undefined, undefined, { timeout: 5000 });
    await expect.poll(() => pixel(page, 60)).toEqual([128, 0, 128, 255]);
    const supported = await page.evaluate(() =>
      Boolean(
        window.Worker &&
        typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function' &&
        window.OffscreenCanvas &&
        new OffscreenCanvas(1, 1).getContext('2d'),
      ),
    );
    expect(await page.evaluate(() => window.player.threaded)).toBe(supported);
    await page.evaluate(() => {
      window.player.resize(240, 120, 2);
      window.player.seek(0);
    });
    await expect.poll(() => pixel(page, 20)).toEqual([255, 0, 0, 255]);
    await expect.poll(() => page.evaluate(() => document.querySelector('canvas')!.width)).toBe(480);
    await page.evaluate(() => window.player.play());
    await expect.poll(() => pixel(page, 100)).toEqual([0, 0, 255, 255]);
    expect(await pixel(page, 20)).toEqual([0, 0, 0, 0]);
    await page.evaluate(() => {
      window.player.destroy();
      window.player.destroy();
      window.player.play();
    });
  });
}
