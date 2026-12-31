import { expect, test } from '@playwright/test';
import { present } from '../../src/present.ts';

for (const mode of ['native', 'canvas']) {
  test(`focused ${mode} regions consume keys once and preserve button activation`, async ({ page }) => {
    await page.goto('/tests/browser/native-scrolling/?keys&kind=' + (mode === 'native' ? 'required' : 'canvas'));
    const region = page.getByRole('region', { name: 'Native rows' });
    await expect(region).toHaveAttribute('tabindex', '0');
    const snapshot = () =>
      page.evaluate(() => {
        const { root, scroll } = window.nativeScrolling;
        root.frame();
        return scroll.getSnapshot();
      });
    await region.focus();
    await expect(region).toBeFocused();
    await page.keyboard.press('Space');
    expect(await snapshot()).toMatchObject({ mode, offset: 204 });
    await page.keyboard.press('Shift+Space');
    expect((await snapshot()).offset).toBe(0);
    await page.keyboard.press('Tab');
    const first = region.getByRole('button', { name: 'Row 0', exact: true });
    await expect(first).toBeFocused();
    await page.keyboard.press('Space');
    expect((await snapshot()).offset).toBe(0);
    await expect
      .poll(async () => {
        await snapshot();
        return region.getByRole('button', { name: 'Row 0 selected' }).count();
      })
      .toBe(1);
    await page.keyboard.press('ArrowDown');
    expect((await snapshot()).offset).toBe(48);
    await region.focus();
    if (mode === 'native')
      await page.locator('[data-ludic-scroll]').evaluate((el) => {
        el.scrollTop = 100;
      });
    await page.keyboard.press('PageDown');
    expect((await snapshot()).offset).toBe(mode === 'native' ? 304 : 252);
    await page.keyboard.press('End');
    expect((await snapshot()).offset).toBe(7760);
    await page.keyboard.press('Home');
    expect((await snapshot()).offset).toBe(0);
  });
}

test('a pressable region keeps activation and relinquishes focus when the opt-in is removed', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?keys&kind=key-press');
  const region = page.getByRole('region', { name: 'Native rows' });
  await expect(region).toHaveAttribute('tabindex', '0');
  await region.focus();
  await page.keyboard.press('Space');
  await expect(region.getByRole('button', { name: 'Row 0 selected' })).toBeAttached();
  expect(await page.evaluate(() => window.nativeScrolling.scroll.getSnapshot().offset)).toBe(0);
  await page.evaluate(() => window.nativeScrolling.change('key-off'));
  await expect(page.locator('[data-ludic-scroll]')).toBeAttached();
  await expect(region).not.toHaveAttribute('tabindex');
  await expect(region).not.toBeFocused();
  await expect(region.getByRole('button', { name: 'Row 0 selected' })).toBeAttached();
});

for (const mode of ['auto', 'canvas']) {
  test(`accessible clicks on a ${mode} scroll region ignore nested activations`, async ({ page }) => {
    await page.goto('/tests/browser/native-scrolling/?keys&press-region&kind=' + mode);
    const region = page.getByRole('region', { name: 'Native rows' });
    await expect(region).toHaveAttribute('tabindex', '0');
    await region.getByRole('button', { name: 'Row 1', exact: true }).evaluate((el: HTMLElement) => el.click());
    await expect(region.getByRole('button', { name: 'Row 1 selected' })).toBeAttached();
    await region.evaluate((el: HTMLElement) => el.click());
    await expect(region.getByRole('button', { name: 'Row 0 selected' })).toBeAttached();
  });
}

for (const closeTo of ['auto', 'key-off']) {
  test(`modal return follows the current region mirror when closing to ${closeTo}`, async ({ page }) => {
    await page.goto('/tests/browser/native-scrolling/?keys&focus-log');
    const region = page.getByRole('region', { name: 'Native rows' });
    await expect(region.locator('[data-ludic-scroll]')).toBeAttached();
    await region.focus();
    await expect(region).toBeFocused();
    const original = present(await region.elementHandle(), 'original element');
    await page.evaluate(() => window.nativeScrolling.change('key-modal'));
    await expect(page.getByRole('button', { name: 'Close dialog' })).toBeFocused();
    await expect(page.locator('[data-ludic-scroll]')).toHaveCount(0);
    expect(await original.evaluate((el) => el.isConnected)).toBe(false);
    await page.evaluate((kind) => window.nativeScrolling.change(kind), closeTo);
    await expect(region.locator('[data-ludic-scroll]')).toBeAttached();
    const target = closeTo === 'auto' ? region : page.locator('canvas').first();
    await expect(target).toBeFocused();
    const log = () => page.evaluate(() => window.nativeScrolling.regionFocus);
    const events = closeTo === 'auto' ? ['focus', 'blur', 'focus'] : ['focus', 'blur'];
    expect(await log()).toEqual(events);
    await original.evaluate((el) => {
      el.dispatchEvent(new FocusEvent('focus'));
      el.dispatchEvent(new FocusEvent('blur'));
    });
    expect(await log()).toEqual(events);
    await expect(target).toBeFocused();
  });
}
