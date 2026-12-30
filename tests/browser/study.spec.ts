import { expect, test } from '@playwright/test';

test('motion study has deterministic poses and an explicit playback control', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Check worker delivery with the built Chromium site');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const worker = page.waitForEvent('worker', { predicate: (w) => w.url().includes('motion-worker'), timeout: 10000 });
  await page.goto('http://127.0.0.1:6174/');
  await worker;
  const surface = page.locator('#motion-study');
  await expect(page.getByRole('button', { name: 'Play motion' })).toBeVisible();
  const ink = () =>
    surface.evaluate((canvas: HTMLCanvasElement) => {
      const target = document.createElement('canvas');
      target.width = 160;
      target.height = 120;
      const ctx = target.getContext('2d')!;
      ctx.drawImage(canvas, 0, 0, 160, 120);
      return ctx.getImageData(0, 0, 160, 120).data.filter((a, i) => i % 4 === 3 && a > 50).length;
    });
  await expect.poll(ink).toBeGreaterThan(100);
  const initial = await ink();
  await page.getByRole('button', { name: 'Wave', exact: true }).click();
  await expect.poll(ink).not.toBe(initial);
  await page.getByRole('button', { name: 'Orbit', exact: true }).click();
  await expect.poll(ink).toBe(initial);
  await page.getByRole('button', { name: 'Play motion' }).click();
  await expect.poll(ink).not.toBe(initial);
  await page.getByRole('button', { name: 'Pause motion' }).click();
  await expect(page.getByRole('button', { name: 'Play motion' })).toBeVisible();
});
