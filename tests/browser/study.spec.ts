import { expect, test } from '@playwright/test';

test('motion study has deterministic poses and an explicit playback control', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Check worker delivery with the built Chromium site');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const worker = page.waitForEvent('worker', { predicate: (w) => w.url().includes('motion-worker'), timeout: 10000 });
  await page.goto('http://127.0.0.1:6174/');
  await worker;
  // The study is resized when the page takes its final layout.
  await expect(page.locator('html')).toHaveClass(/\bpainted\b/);
  const surface = page.locator('#motion-study');
  await expect(page.getByRole('button', { name: 'Play motion' })).toBeVisible();
  const ink = () =>
    surface.evaluate((canvas: HTMLCanvasElement) => {
      const target = document.createElement('canvas');
      target.width = 160;
      target.height = 120;
      const ctx = target.getContext('2d');
      if (!ctx) throw new Error('Missing 2d context');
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

test('runtime guide exposes keyboard-copyable recovery code and rollback', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Clipboard permissions for installed Chromium');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('http://127.0.0.1:6174/guide/#runtime-choice');
  const section = page.locator('#runtime-choice');
  await expect(section).toContainText('offline atlases');
  const copy = section.locator('[data-copy-code]');
  await copy.focus();
  await copy.press('Enter');
  await expect(copy).toHaveText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('recoverCanvas(previous)');
  await section.locator('a[href="#motion-study"]').click();
  await expect(page).toHaveURL(/#motion-study$/);
});
