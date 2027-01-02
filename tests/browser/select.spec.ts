import { panTouch } from './touch-pan.ts';
import { control, expect, test, type Page } from '../controls.ts';

declare global {
  interface Window {
    opened: string[];
    loss?: WEBGL_lose_context | null;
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

test('an element to press leaves the presses to what covers its control', async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(HTMLSelectElement.prototype, 'showPicker'));
  await open(page);
  await expect(elements(page)).toHaveCount(2);
  await page.evaluate(() => window.select.state.cover());
  const cover = control(page, 'button', { name: 'Cover' });
  await expect(cover).toBeVisible();
  const { x, y, width, height } = await planet(page).boundingBox();
  const at = (left: number) =>
    page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.hasAttribute('data-ludic-picker'), [
      x + left,
      y + height / 2,
    ] as const);
  // The cover lies over the middle. Both sides still open the picker.
  await expect.poll(() => at(130)).toBe(false);
  expect(await at(20)).toBe(true);
  expect(await at(width - 10)).toBe(true);
  await page.mouse.click(x + 130, y + height / 2);
  await expect.poll(() => page.evaluate(() => window.select.state.covers)).toBe(1);
  await expect(elements(page).first()).not.toBeFocused();
});

for (const asks of [true, false])
  test(`the picker's element follows a control that moves${asks ? '' : ', where it takes the press'}`, async ({
    page,
  }) => {
    if (asks) await record(page);
    else await page.addInitScript(() => Reflect.deleteProperty(HTMLSelectElement.prototype, 'showPicker'));
    await page.goto('/tests/browser/select/?worker');
    await planet(page).focus();
    const before = (await planet(page).boundingBox()).x;
    await page.evaluate(() => window.select.state.move());
    const gap = async () => {
      // The control can go on between the two answers, but by far less than it has moved.
      const element = await elements(page).first().boundingBox();
      const { x } = await planet(page).boundingBox();
      return { moved: x - before, gap: x - (element?.x ?? NaN) };
    };
    await expect.poll(async () => (await gap()).moved).toBeGreaterThan(30);
    const seen = await gap();
    expect(seen.moved).toBeLessThan(80);
    expect(Math.abs(seen.gap)).toBeLessThan(15);
    await expect.poll(gap, { timeout: 8000 }).toEqual({ moved: 80, gap: 0 });
  });

test('an element to press has the outline of a control that was turned', async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(HTMLSelectElement.prototype, 'showPicker'));
  await page.goto('/tests/browser/select/?worker');
  const before = await planet(page).boundingBox();
  const [x, y] = [before.x + before.width / 2, before.y + before.height / 2];
  const at = (right: number, down: number) =>
    page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.getAttribute('aria-label') === 'Planet', [
      x + right,
      y + down,
    ] as const);
  await expect.poll(() => at(90, 0)).toBe(true);
  await page.evaluate(() => window.select.state.turn());
  // It lies along the diagonal now: 200 by 44 pixels in a square of 173.
  await expect.poll(async () => (await planet(page).boundingBox()).height, { timeout: 8000 }).toBeCloseTo(172.5, 0);
  expect(await at(0, 0)).toBe(true);
  expect(await at(-60, -60)).toBe(true);
  // The next control lies in front of this end.
  expect(await at(60, 60)).toBe(false);
  expect(await at(60, -60)).toBe(false);
  expect(await at(70, 0)).toBe(false);
});

for (const asks of [true, false])
  test(`no choice arrives while the canvas has lost its context${asks ? '' : ', where the element takes the press'}`, async ({
    page,
  }) => {
    if (asks) await record(page);
    else await page.addInitScript(() => Reflect.deleteProperty(HTMLSelectElement.prototype, 'showPicker'));
    await page.addInitScript(() => {
      const original = Reflect.get(HTMLCanvasElement.prototype, 'getContext') as (...args: unknown[]) => unknown;
      Reflect.set(HTMLCanvasElement.prototype, 'getContext', function (this: HTMLCanvasElement, ...args: unknown[]) {
        const context = original.apply(this, args);
        if (context instanceof WebGLRenderingContext || context instanceof WebGL2RenderingContext)
          window.loss ??= context.getExtension('WEBGL_lose_context');
        return context;
      });
    });
    await open(page);
    await planet(page).focus();
    const element = elements(page).first();
    await expect(element).toBeFocused();
    await page.evaluate(() => window.loss?.loseContext());
    await expect(element).not.toBeFocused();
    // A picker that was open can still answer.
    const answer = () =>
      element.evaluate((element: HTMLSelectElement) => {
        element.selectedIndex = 3;
        element.dispatchEvent(new Event('change'));
      });
    await answer();
    expect(await page.evaluate(() => window.select.state.changes)).toBe(0);
    await page.evaluate(() => window.loss?.restoreContext());
    await expect
      .poll(async () => {
        await planet(page).focus();
        return element.evaluate((element) => element.matches(':focus'));
      })
      .toBe(true);
    await expect(element).toHaveValue('earth');
    await answer();
    await expect(planet(page)).toHaveInfo({ valueText: 'Mars' });
  });

test('a mouse over an element to press hovers the control', async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(HTMLSelectElement.prototype, 'showPicker'));
  await open(page);
  await expect(elements(page)).toHaveCount(2);
  const { x, y } = await planet(page).boundingBox();
  const hovers = () => page.evaluate(() => window.select.state.hovers);
  await page.mouse.move(x + 20, y + 10);
  await page.mouse.move(x + 30, y + 20);
  await expect.poll(hovers).toEqual([true]);
  await page.mouse.move(x + 30, y - 30);
  await expect.poll(hovers).toEqual([true, false]);
});

test('a press on an element to press reaches the control, also when its release is lost', async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(HTMLSelectElement.prototype, 'showPicker'));
  await open(page);
  // The open menu would take what follows.
  await page.evaluate(() => addEventListener('mousedown', (event) => event.preventDefault(), { capture: true }));
  const { x, y } = await planet(page).boundingBox();
  const pointers = () => page.evaluate(() => window.select.state.pointers.splice(0));
  await page.mouse.move(x + 20, y + 10);
  await page.mouse.down();
  await expect.poll(pointers).toEqual(['down']);
  await page.mouse.up();
  await expect.poll(pointers).toEqual(['up']);
  await page.evaluate(() => {
    const stop = (event: Event) => event.stopImmediatePropagation();
    addEventListener('pointerup', stop, { capture: true, once: true });
  });
  await page.mouse.down();
  await expect.poll(pointers).toEqual(['down']);
  await page.mouse.up();
  await page.mouse.move(x + 24, y + 12);
  await expect.poll(pointers).toEqual(['cancel']);
  // Nothing holds the next press.
  await control(page, 'button', { name: 'After' }).click();
  await expect.poll(pointers).toEqual(['after']);
});

for (const mode of ['canvas', 'auto'])
  test(`a finger on an element to press scrolls what is under it (${mode})`, async ({
    page,
    browserName,
    hasTouch,
  }) => {
    await page.addInitScript(() => Reflect.deleteProperty(HTMLSelectElement.prototype, 'showPicker'));
    await page.goto(`/tests/browser/select/?rows&mode=${mode}`);
    await expect(control(page, 'combobox', { name: 'First' })).toBeVisible();
    test.skip(browserName !== 'chromium' || !hasTouch, 'Only Chromium can be sent a real touch');
    const element = page.locator('[data-ludic-picker][aria-label="First"]');
    await expect(element).toHaveCount(1);
    const rows = () => control(page, 'combobox', { name: 'First' }).boundingBox();
    await expect
      .poll(() => element.evaluate((element) => !!element.closest('[data-ludic-scroll]')))
      .toBe(mode === 'auto');
    const before = (await rows()).y;
    await panTouch(page, element, 36);
    await expect.poll(async () => (await rows()).y).toBeLessThan(before - 15);
    await expect(element).not.toBeFocused();
    // The next one came into view under its element, which still takes a tap.
    const { x, y, width } = await control(page, 'combobox', { name: 'Second' }).boundingBox();
    await page.touchscreen.tap(x + width / 2, y + 8);
    await expect(control(page, 'combobox', { name: 'Second' })).toBeFocused();
    await expect(page.locator('[data-ludic-picker][aria-label="Second"]')).toBeFocused();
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

test.describe('the keys of an open menu', () => {
  // Skipped before the hooks run: inside the test, the check after each test would still run, on a page never opened.
  test.skip(({ browserName }) => browserName !== 'chromium', 'The keys that work an open menu differ between browsers');
  test('the real picker opens, and its choice comes back', async ({ page }) => {
    await open(page);
    await planet(page).click();
    await expect(elements(page)).toBeFocused();
    expect(await elements(page).evaluate((element) => element.matches(':open'))).toBe(true);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(planet(page)).toHaveInfo({ valueText: 'Mars' });
    await expect(planet(page)).toBeFocused();
  });
});
