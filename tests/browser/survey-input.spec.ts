import { test, expect } from '@playwright/test';

test('movement stops when focus leaves the survey before keyup', async ({ page }) => {
  await page.goto('/tests/browser/survey-input.html');
  await expect(page.locator('#survey-stage')).toHaveAttribute('data-ready', 'true');
  await page.locator('#survey-ui').focus();
  await page.keyboard.down('w');
  const speed = () =>
    page.evaluate(() => {
      const { game } = (window as any).survey;
      game.tick(0.05);
      return game.read().speed;
    });
  expect(await speed()).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Pause survey', exact: true }).focus();
  expect(await speed()).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Outside' }).focus();
  await page.keyboard.up('w');
  expect(await speed()).toBe(0);
});
