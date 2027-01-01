import { expect, test, type Page } from '@playwright/test';
import { present } from '../../src/present.ts';

// The keyboard is simulated: each test shrinks the visual viewport, which is all that the page can observe
// of a keyboard that overlays it. Opening a real one still needs a physical device.
const covered = 260;
const visible = (page: Page) => page.evaluate((height) => innerHeight - height, covered);
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
// A plain focus() also asks the browser to scroll an off-screen field into view, and it may move the page to do so.
// Without that request, any movement these tests see is the runtime's.
const focus = (page: Page, name: string) =>
  field(page, name).evaluate((element) => (element as HTMLElement).focus({ preventScroll: true }));
const bottom = async (page: Page, name: string) => {
  const box = present(await field(page, name).boundingBox(), name);
  return box.y + box.height;
};
const state = (page: Page) => page.evaluate(() => window.keyboard.state());

test.beforeEach(async ({ page }) => {
  // The canvas fills the page, so the keyboard covers its lower part.
  await page.setViewportSize({ width: 320, height: 560 });
  await page.goto('/tests/browser/keyboard/');
  await expect(page.locator('output')).toHaveText('ready');
  await expect(field(page, 'First')).toBeVisible();
});

test('a keyboard lifts the focused field above it through both regions, once', async ({ page }) => {
  await focus(page, 'Second');
  const before = await state(page);
  expect(await bottom(page, 'Second')).toBeGreaterThan(await visible(page));
  await page.evaluate((height) => {
    window.keyboard.offsets.length = 0;
    window.keyboard.cover(height);
  }, covered);
  // Eight pixels stay free between the field and the keyboard.
  await expect.poll(() => bottom(page, 'Second')).toBeLessThanOrEqual((await visible(page)) - 7);
  const lifted = await state(page);
  expect(lifted.inset).toBe(covered);
  expect(lifted.outer + lifted.inner).toBeGreaterThan(before.outer + before.inner);
  // The regions share the distance. Moving each by all of it would push the field past the keyboard's edge.
  expect(await bottom(page, 'Second')).toBeCloseTo((await visible(page)) - 8, 0);
  // Later frames and a repeated notification find the field in place.
  await page.evaluate((height) => window.keyboard.cover(height), covered);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  expect(await state(page)).toEqual(lifted);
  const moves = await page.evaluate(() => window.keyboard.offsets);
  expect(new Set(moves.map(String)).size).toBeLessThanOrEqual(2);
  await expect(field(page, 'Second')).toBeFocused();
  expect(await page.evaluate(() => [window.keyboard.presses(), scrollY])).toEqual([0, 0]);
});

test('a taller keyboard lifts the field again, and closing it leaves the offsets alone', async ({ page }) => {
  await focus(page, 'Second');
  await page.evaluate((height) => window.keyboard.cover(height), covered);
  await expect.poll(() => bottom(page, 'Second')).toBeLessThanOrEqual((await visible(page)) - 7);
  await page.evaluate((height) => window.keyboard.cover(height + 60), covered);
  await expect.poll(() => bottom(page, 'Second')).toBeLessThanOrEqual((await visible(page)) - 67);
  const lifted = await state(page);
  await page.evaluate(() => window.keyboard.cover(0));
  await expect.poll(async () => (await state(page)).inset).toBe(0);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  expect(await state(page)).toEqual({ ...lifted, inset: 0 });
});

test('focus moved while the keyboard is open reveals the next field above it', async ({ page }) => {
  await focus(page, 'First');
  await page.evaluate((height) => window.keyboard.cover(height), covered);
  await expect.poll(() => bottom(page, 'First')).toBeLessThanOrEqual((await visible(page)) - 7);
  await focus(page, 'Last');
  await expect.poll(() => bottom(page, 'Last')).toBeLessThanOrEqual((await visible(page)) - 7);
  await expect(field(page, 'Last')).toBeFocused();
  expect(await page.evaluate(() => [window.keyboard.presses(), scrollY])).toEqual([0, 0]);
});

test('a keyboard without a focused field moves nothing', async ({ page }) => {
  const before = await state(page);
  await page.evaluate((height) => window.keyboard.cover(height), covered);
  await expect.poll(async () => (await state(page)).inset).toBe(covered);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  expect(await state(page)).toEqual({ ...before, inset: covered });
});
