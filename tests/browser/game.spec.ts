import { test, expect } from '@playwright/test';
import { present } from '../../src/present.ts';

test('the built game launches, scopes pause input and resumes with keyboard', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('http://127.0.0.1:6174/play/orbital-relay/');
  await page.getByRole('button', { name: 'Launch courier', exact: true }).press('Enter');
  await expect(page.locator('#game-ui')).toBeFocused();
  await expect(page.locator('#game-stats')).toContainText('2 MSDF families');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Resume flight', exact: true })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Pause flight', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Pause flight', exact: true })).toBeAttached();
  await expect(page.locator('#game-ui')).toBeFocused();
  expect(errors).toEqual([]);
});

test('the built game fits a narrow viewport with both font families', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('http://127.0.0.1:6174/play/orbital-relay/');
  await expect(page.getByRole('button', { name: 'Launch courier', exact: true })).toBeAttached();
  await expect(page.locator('#game-stats')).toContainText('2 MSDF families');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
    true,
  );
  const box = present(await page.locator('#game-ui').boundingBox(), 'bounding box');
  expect(box.width).toBeLessThanOrEqual(320);
  expect(box.height).toBeGreaterThan(0);
});

test('an embedded game leaves the page focus alone and lets Tab pass through it', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'Safari tabs to buttons only with a system setting');
  // Still scenes: software rendering would otherwise slow every key press.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('http://127.0.0.1:6174/');
  // The embed moves when the page takes its final layout.
  await expect(page.locator('html')).toHaveClass(/\bpainted\b/);
  const launch = page.frameLocator('.game-embed iframe').getByRole('button', { name: 'Launch courier', exact: true });
  await page.locator('.game-embed').scrollIntoViewIfNeeded();
  await expect(launch).toBeAttached();
  await expect(launch).not.toBeFocused();
  await page.getByRole('button', { name: /^(Play|Pause) motion$/ }).focus();
  const after = page.getByRole('link', { name: /Open the game/ });
  let reached = false;
  for (let i = 0; i < 12 && !(await after.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
    reached ||= await launch.evaluate((el) => el === document.activeElement);
  }
  expect(reached).toBe(true);
  await expect(after).toBeFocused();
});
