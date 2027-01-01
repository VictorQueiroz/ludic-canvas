import { control, expect, test, type Page } from '../controls.ts';

declare global {
  interface Window {
    opened: string[];
  }
}
const planet = (page: Page) => control(page, 'combobox', { name: 'Planet' });
const elements = (page: Page) => page.locator('[data-ludic-picker]');

/** Records what would open. The browser's own menu lies outside the page, where a test cannot look. */
const record = (page: Page) =>
  page.addInitScript(() => {
    window.opened = [];
    HTMLSelectElement.prototype.showPicker = function () {
      window.opened.push([...this.options].map(({ label, disabled }) => (disabled ? `(${label})` : label)).join());
    };
  });
const open = async (page: Page) => {
  await page.goto('/tests/browser/select/');
  await expect(planet(page)).toBeVisible();
};
test.afterEach(async ({ page }) => {
  expect(await page.evaluate(() => window.select.errors)).toEqual([]);
});

test('a press opens the platform picker, whose choice reaches the application', async ({ page }) => {
  await record(page);
  await open(page);
  await expect(elements(page)).toHaveCount(0);
  await planet(page).click();
  await expect(planet(page)).toBeFocused();
  expect(await page.evaluate(() => window.opened)).toEqual(['Mercury,(Venus),Earth,Mars']);
  const element = elements(page);
  await expect(element).toBeFocused();
  await expect(element).toHaveValue('earth');
  const [painted, native] = [await planet(page).boundingBox(), await element.boundingBox()];
  expect(native).toEqual({ x: painted.x, y: painted.y, width: painted.width, height: painted.height });

  await element.selectOption('mars');
  await expect(planet(page)).toHaveInfo({ valueText: 'Mars' });
  // The application has the last word.
  await page.evaluate(() => (window.select.state.keep = true));
  await element.selectOption('mercury');
  await expect.poll(() => page.evaluate(() => window.select.state.changes)).toBe(2);
  await expect(element).toHaveValue('mars');
  await expect(planet(page)).toHaveInfo({ valueText: 'Mars' });
});

test('keys reach the platform, and Tab goes on through the canvas', async ({ page }) => {
  await record(page);
  await open(page);
  await control(page, 'button', { name: 'Before' }).focus();
  await page.keyboard.press('Tab');
  await expect(planet(page)).toBeFocused();
  await expect(elements(page)).toBeFocused();
  // Browsers find an option by its first letter.
  await page.keyboard.press('m');
  await expect(planet(page)).not.toHaveInfo({ valueText: 'Earth' });
  await page.keyboard.press('Tab');
  await expect(control(page, 'button', { name: 'After' })).toBeFocused();
  await expect(page.locator('canvas')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(planet(page)).toBeFocused();
});

test('a select in a shadow root opens and is left', async ({ page }) => {
  await record(page);
  await page.goto('/tests/browser/select/?shadow');
  const canvas = page.locator('canvas');
  const select = control(canvas, 'combobox', { name: 'Planet' });
  await select.click();
  await expect(select).toBeFocused();
  expect(await page.evaluate(() => window.opened)).toHaveLength(1);
  await elements(page).selectOption('mars');
  await expect(select).toHaveInfo({ valueText: 'Mars' });
  await page.keyboard.press('Tab');
  await expect(control(canvas, 'button', { name: 'After' })).toBeFocused();
  await expect(select).not.toBeFocused();
});

test('a browser that cannot open one on request gets an element to press', async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(HTMLSelectElement.prototype, 'showPicker'));
  await open(page);
  await expect(elements(page)).toHaveCount(2);
  const element = elements(page).first();
  const box = await planet(page).boundingBox();
  const top = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.getAttribute('aria-label'), [
    box.x + 20,
    box.y + 20,
  ] as const);
  expect(top).toBe('Planet');
  await expect(elements(page).last()).toBeDisabled();
  await element.focus();
  await expect(planet(page)).toBeFocused();
  await element.selectOption('mars');
  await expect(planet(page)).toHaveInfo({ valueText: 'Mars' });
  await page.evaluate(() => window.select.state.show(false));
  await expect(elements(page)).toHaveCount(1);
});

test('removing a focused select or its root leaves nothing behind', async ({ page }) => {
  await record(page);
  await open(page);
  await planet(page).focus();
  await expect(elements(page)).toBeFocused();
  await page.evaluate(() => window.select.state.show(false));
  await expect(planet(page)).toHaveCount(0);
  await expect(elements(page)).not.toBeFocused();
  const closed = await control(page, 'combobox', { name: 'Closed' }).boundingBox();
  await page.mouse.click(closed.x + 20, closed.y + 20);
  expect(await page.evaluate(() => window.opened)).toEqual([]);
  await page.evaluate(() => window.select.ui.destroy());
  await expect(elements(page)).toHaveCount(0);
});

test('the real picker opens, and its choice comes back', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The keys that work an open menu differ between browsers');
  await open(page);
  await planet(page).click();
  await expect(elements(page)).toBeFocused();
  expect(await elements(page).evaluate((element) => element.matches(':open'))).toBe(true);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(planet(page)).toHaveInfo({ valueText: 'Mars' });
  await expect(planet(page)).toBeFocused();
});
