import { expect, test, type Page } from '@playwright/test';
import { present } from '../../src/present.ts';

// A MacBook trackpad over a canvas-scrolled region: past an end the content stretches with growing resistance,
// the wheel stays in the region (as overscroll-behavior: contain keeps it in a native one), and once the input
// stops it springs back, as the system's and the browser's own scroll views do. Ctrl + wheel (a pinch) is the
// browser's zoom, never a scroll.

const state = (page: Page, name: string) => page.evaluate((n) => window.elastic.state(n), name);
const wheel = (page: Page, name: string, deltaY: number, ctrlKey = false) =>
  page.evaluate(([n, d, c]) => window.elastic.wheel(n, d, c) as boolean, [name, deltaY, ctrlKey] as const);

test.skip(({ isMobile }) => isMobile, 'trackpad');

test('scrolling past either end stretches, resists, keeps the wheel and springs back', async ({ page }) => {
  await page.goto('/tests/browser/elastic/');
  await expect(page.locator('output')).toHaveText('ready');
  await expect.poll(async () => (await state(page, 'canvas')).max).toBeGreaterThan(0);
  // Fingers pulling slowly past the top: the content follows less and less.
  expect(await wheel(page, 'canvas', -8)).toBe(true);
  const first = await state(page, 'canvas');
  expect(first.scrollY).toBe(0);
  expect(first.overscrollY).toBeLessThan(0);
  expect(-first.overscrollY).toBeLessThan(8);
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(40);
    await wheel(page, 'canvas', -8);
  }
  const far = await state(page, 'canvas');
  expect(-far.overscrollY).toBeGreaterThan(-first.overscrollY);
  expect(-far.overscrollY).toBeLessThan(far.height * 0.75);
  // Scrolling back first undoes the stretch.
  await wheel(page, 'canvas', 20);
  expect((await state(page, 'canvas')).overscrollY).toBeGreaterThan(far.overscrollY);
  // Fingers lifted: it springs back to rest within half a second.
  await expect.poll(async () => (await state(page, 'canvas')).overscrollY).toBe(0);
  expect(await state(page, 'canvas')).toMatchObject({ scrollY: 0, overscrollY: 0 });
  // The bottom stretches the other way.
  await wheel(page, 'canvas', 5000);
  await wheel(page, 'canvas', 60);
  const bottom = await state(page, 'canvas');
  expect(bottom.scrollY).toBe(bottom.max);
  expect(bottom.overscrollY).toBeGreaterThan(0);
  await expect.poll(async () => (await state(page, 'canvas')).overscrollY).toBe(0);
  expect((await state(page, 'canvas')).overscrollY).toBe(0);
  // A pinch (Ctrl + wheel) neither scrolls nor stretches; the browser zooms.
  expect(await wheel(page, 'canvas', -80, true)).toBe(false);
  expect((await state(page, 'canvas')).scrollY).toBe(bottom.max);
});

test('a fast swipe into an end bounces briefly and settles while its momentum still arrives', async ({ page }) => {
  await page.goto('/tests/browser/elastic/');
  await expect(page.locator('output')).toHaveText('ready');
  await expect.poll(async () => (await state(page, 'canvas')).max).toBeGreaterThan(0);
  // Down the list a little, then a flick up whose momentum (decaying deltas, every 16 ms for a second) runs
  // into the top: as macOS sends it.
  await wheel(page, 'canvas', 120);
  await page.waitForTimeout(200);
  const trace = await page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const e = window.elastic;
        const seen: number[] = [];
        let delta = -45;
        const send = setInterval(() => {
          e.wheel('canvas', delta);
          delta *= 0.95;
          if (Math.abs(delta) < 0.5) clearInterval(send);
        }, 16);
        const watch = () => {
          seen.push(e.state('canvas').overscrollY);
          if (seen.length < 90) requestAnimationFrame(watch);
          else resolve(seen);
        };
        requestAnimationFrame(watch);
      }),
  );
  const deepest = Math.min(...trace);
  // A bounce of tens of pixels, not the momentum's remaining hundreds turned into stretch.
  expect(deepest).toBeLessThan(-3);
  expect(deepest).toBeGreaterThan(-80);
  expect(trace.at(-1)).toBe(0);
  expect(await state(page, 'canvas')).toMatchObject({ scrollY: 0, overscrollY: 0 });
});

test("the natively scrolled region is the browser's own scroller, contained", async ({ page }) => {
  await page.goto('/tests/browser/elastic/');
  await expect(page.locator('output')).toHaveText('ready');
  await expect.poll(async () => (await state(page, 'canvas')).max).toBeGreaterThan(0);
  const viewport = page.locator('[data-ludic-scroll]').first();
  await expect(viewport).toHaveCount(1);
  expect(await viewport.evaluate((el) => getComputedStyle(el).overscrollBehaviorY)).toBe('contain');
  expect(await viewport.evaluate((el) => getComputedStyle(el).overflowY)).toBe('scroll');
});

test('canvas edge motion follows live browser motion preferences', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/tests/browser/elastic/');
  await expect(page.locator('output')).toHaveText('ready');
  await expect.poll(async () => (await state(page, 'canvas')).max).toBeGreaterThan(0);
  expect(await wheel(page, 'canvas', -20)).toBe(true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => wheel(page, 'canvas', -20)).toBe(false);
  await expect.poll(async () => (await state(page, 'canvas')).overscrollY).toBe(0);
  expect(await wheel(page, 'canvas', 20)).toBe(true);
  expect(await state(page, 'canvas')).toMatchObject({ scrollY: 20, overscrollY: 0 });
  expect(await wheel(page, 'canvas', -30)).toBe(true);
  expect(await state(page, 'canvas')).toMatchObject({ scrollY: 0, overscrollY: 0 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(() => wheel(page, 'canvas', -20)).toBe(true);
});

test('regions scroll on the canvas by default and coast after a touch', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Sends touches through the DevTools protocol');
  await page.goto('/tests/browser/elastic/?default');
  await expect(page.locator('output')).toHaveText('ready');
  await expect.poll(async () => (await state(page, 'native')).max).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.elastic.scroll.getSnapshot().mode)).toBe('canvas');
  await expect(page.locator('[data-ludic-scroll], [data-ludic-scroll-tile]')).toHaveCount(0);
  const box = present(await page.locator('canvas').boundingBox(), 'canvas');
  const x = box.x + box.width * 0.75;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x, y, id: 1 }] });
  await touch('touchStart', box.y + 250);
  for (let y = 230; y >= 110; y -= 20) await touch('touchMove', box.y + y);
  const held = (await state(page, 'native')).scrollY;
  await touch('touchEnd');
  await expect.poll(async () => (await state(page, 'native')).scrollY).toBeGreaterThan(held + 40);
});
