import { test, expect, type Locator } from '@playwright/test';
import { present } from '../../src/present.ts';

// Gallery contracts test scene switching; animated entrance has dedicated runtime coverage.
test.use({ reducedMotion: 'reduce' });

async function expectPlayerVisible(player: Locator) {
  // Selecting a game replaces the frame after its name changes, and a frame being removed has no box.
  await expect(async () => {
    const box = present(await player.boundingBox(), 'bounding box');
    // WebKit can round a half-visible frame just below 0.5; permit one CSS pixel.
    await expect(player).toBeInViewport({ ratio: Math.max(0, 0.5 - 1 / box.height), timeout: 1000 });
  }).toPass({ timeout: 5000 });
}

// A game loads its scene, fonts and shaders before its first control exists.
const started = { timeout: 20000 };

test('the Play gallery switches one game viewport and its integration notes', async ({ page }, testInfo) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('http://127.0.0.1:6174/play/');
  const orbital = page.getByRole('button', { name: /Orbital Relay/ });
  const kestrel = page.getByRole('button', { name: /Kestrel Survey/ });
  const player = page.locator('#example-player');
  const game = page.frameLocator('#example-player');
  await expect(player).toHaveAttribute('src', '/play/orbital-relay/?embed=1');
  await player.scrollIntoViewIfNeeded();
  await expectPlayerVisible(player);
  await expect(orbital).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('iframe')).toHaveCount(1);
  await expect(game.getByRole('button', { name: 'Launch courier', exact: true })).toBeAttached(started);
  expect(
    await page
      .locator('.game-thumbnail img')
      .evaluateAll((images) => images.every((image) => (image as HTMLImageElement).naturalWidth > 0)),
  ).toBe(true);
  await kestrel.click();
  await expect(kestrel).toHaveAttribute('aria-pressed', 'true');
  await expect(orbital).toHaveAttribute('aria-pressed', 'false');
  await expect(player).toHaveAttribute('data-example', 'kestrel-survey');
  if (await page.evaluate(() => matchMedia('(max-width: 1100px)').matches)) {
    await expect
      .poll(() =>
        page.evaluate(() => {
          const viewer = document.querySelector('.example-viewer');
          const header = document.querySelector('header');
          if (!viewer || !header) throw new Error('Missing gallery layout');
          return Math.abs(viewer.getBoundingClientRect().top - header.getBoundingClientRect().bottom - 12);
        }),
      )
      .toBeLessThanOrEqual(1);
  }
  await expectPlayerVisible(player);
  await expect(game.getByRole('button', { name: 'Pause survey', exact: true })).toBeAttached(started);
  await expect(page.getByRole('heading', { name: 'How Kestrel Survey uses Ludic Canvas.', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'How Orbital Relay uses Ludic Canvas.', exact: true })).toHaveCount(0);
  await expect(game.locator('body')).toHaveClass('game-page embedded');
  await expect(game.getByRole('heading', { name: 'Kestrel Survey', exact: true })).toHaveCount(0);
  // On a phone the whole page is taller than a software GPU's largest texture.
  await page.screenshot({ path: testInfo.outputPath('play-gallery.png') });
  await orbital.press('Enter');
  await expect(player).toHaveAttribute('data-example', 'orbital-relay');
  await expect(game.getByRole('button', { name: 'Launch courier', exact: true })).toBeAttached(started);
  await expect(page.locator('iframe')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('gallery selection supports deep links and browser history', async ({ page }) => {
  test.setTimeout(60000);
  await page.goto('http://127.0.0.1:6174/play/?example=kestrel-survey');
  const player = page.locator('#example-player');
  await expect(player).toHaveAttribute('data-example', 'kestrel-survey');
  await page.getByRole('button', { name: /Orbital Relay/ }).click();
  await expect(page).toHaveURL(/example=orbital-relay/);
  const stacked = await page.evaluate(() => matchMedia('(max-width: 1100px)').matches);
  await page.goBack();
  await expect(page).toHaveURL(/example=kestrel-survey/);
  await expect(player).toHaveAttribute('data-example', 'kestrel-survey');
  if (stacked) await expectPlayerVisible(player);
  await expect(
    page.frameLocator('#example-player').getByRole('button', { name: 'Pause survey', exact: true }),
  ).toBeAttached(started);
  await expect(page.getByRole('button', { name: /Kestrel Survey/ })).toHaveAttribute('aria-pressed', 'true');
  for (let reload = 0; reload < 3; reload++) {
    await page.reload();
    await expect(player).toHaveAttribute('src', '/3d/?embed=1');
    await expect(
      page.frameLocator('#example-player').getByRole('button', { name: 'Pause survey', exact: true }),
    ).toBeAttached(started);
  }
  await page.goForward();
  await expect(player).toHaveAttribute('data-example', 'orbital-relay');
  if (stacked) await expectPlayerVisible(player);
  await expect(
    page.frameLocator('#example-player').getByRole('button', { name: 'Launch courier', exact: true }),
  ).toBeAttached(started);
});

test('the gallery and selected game fit 320 pixels, and legacy embeds still work', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('http://127.0.0.1:6174/play/?example=kestrel-survey');
  const game = page.frameLocator('#example-player');
  await expectPlayerVisible(page.locator('#example-player'));
  await expect(game.getByRole('button', { name: 'Open survey sites', exact: true })).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(
    await game.locator('#survey-ui').evaluate((element) => element.getBoundingClientRect().width),
  ).toBeLessThanOrEqual(320);
  await page.goto('http://127.0.0.1:6174/play/?embed=1');
  await expect(page).toHaveURL(/\/play\/orbital-relay\/\?embed=1$/);
  await expect(page.getByRole('button', { name: 'Launch courier', exact: true })).toBeAttached(started);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
