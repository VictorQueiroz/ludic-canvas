import { control, test, expect, type Page } from '../controls.ts';
import { present } from '../../src/present.ts';

async function catalogue(page: Page) {
  await page.goto('http://127.0.0.1:6174/components/');
  const night = page.locator('#lab-night'),
    field = page.locator('#lab-field');
  await field.locator('canvas[id^="controls-"]').scrollIntoViewIfNeeded();
  await expect(control(field, 'slider', { name: 'Signal strength' })).toBeAttached();
  await night.locator('canvas[id^="controls-"]').scrollIntoViewIfNeeded();
  await expect(control(night, 'slider', { name: 'Signal strength' })).toBeAttached();
  return { night, field };
}

test('shared controls keep state independent and tabs provide one keyboard stop', async ({ page }) => {
  test.setTimeout(60000);
  const { night, field } = await catalogue(page);
  const slider = control(night, 'slider', { name: 'Signal strength' });
  await slider.press('End');
  await expect(slider).toHaveInfo({ valueNow: 1 });
  await expect(control(field, 'slider', { name: 'Signal strength' })).toHaveInfo({ valueNow: 0.4 });
  const hints = control(night, 'switch', { name: 'Enable navigation hints' });
  await hints.press('Space');
  await expect(hints).toHaveInfo({ checked: false });
  await expect(control(field, 'switch', { name: 'Enable navigation hints' })).toHaveInfo({ checked: true });
  await expect(control(night, 'tablist', { name: 'Equipment sections' })).toBeAttached();
  const loadout = control(night, 'tab', { name: 'Loadout' }),
    cargo = control(night, 'tab', { name: 'Cargo' });
  await loadout.press('ArrowRight');
  await expect(cargo).toBeFocused();
  await expect(cargo).toHaveInfo({ selected: true });
  await expect(loadout).toHaveInfo({ tabIndex: -1 });
  await expect(control(night, 'tab', { name: 'Research' })).toBeDisabled();
  await cargo.press('Home');
  await expect(loadout).toHaveInfo({ tabIndex: 0 });
  await loadout.press('Tab');
  await expect(control(night, 'button', { name: 'Equip scanner' })).toBeFocused();
});

test('nested dialogs restore each trigger and isolate only their owning root', async ({ page }) => {
  test.setTimeout(60000);
  const { night, field } = await catalogue(page);
  await control(night, 'button', { name: 'Open settings' }).press('Enter');
  const parent = control(night, 'dialog', { name: 'Interface settings', exact: true });
  await expect(parent).toBeAttached();
  await expect(control(night, 'switch', { name: 'Show telemetry' })).toBeFocused();
  await expect(control(night, 'button', { name: 'Equip scanner' })).toHaveCount(0);
  await expect(control(field, 'button', { name: 'Equip scanner' })).toBeEnabled();
  await control(night, 'button', { name: 'Advanced settings' }).press('Enter');
  const child = control(night, 'dialog', { name: 'Advanced interface settings', exact: true });
  await expect(control(night, 'button', { name: 'Back to settings' })).toBeFocused();
  await control(night, 'button', { name: 'Back to settings' }).press('Tab');
  await expect(control(night, 'button', { name: 'Back to settings' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(child).toHaveCount(0);
  await expect(control(night, 'button', { name: 'Advanced settings' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(parent).toHaveCount(0);
  await expect(control(night, 'button', { name: 'Open settings' })).toBeFocused();
});

test('focus reveals scroll content and disabled controls block real pointer activation', async ({ page }) => {
  test.setTimeout(60000);
  const { night, field } = await catalogue(page);
  await control(night, 'button', { name: 'Focus last cargo' }).press('Enter');
  const last = control(night, 'button', { name: 'Select cargo 12' });
  await expect(last).toBeFocused();
  await expect(control(field, 'button', { name: 'Select cargo 12' })).not.toBeFocused();
  await expect
    .poll(async () => {
      const canvas = await night.locator('canvas[id^="controls-"]').boundingBox(),
        target = await last.boundingBox();
      return Boolean(canvas && target && target.y >= canvas.y && target.y + target.height <= canvas.y + canvas.height);
    })
    .toBe(true);
  await page.getByLabel('Disable controls', { exact: true }).check();
  const equip = control(night, 'button', { name: 'Equip scanner' });
  await expect(equip).toBeDisabled();
  await night.locator('canvas[id^="controls-"]').scrollIntoViewIfNeeded();
  const box = present(await equip.boundingBox(), 'bounding box');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(control(night, 'status', { name: 'Equipped 0 / Cargo - / Hints on' })).toBeAttached();
  await page.getByLabel('Disable controls', { exact: true }).uncheck();
  await expect(equip).toBeEnabled();
  await night.locator('canvas[id^="controls-"]').scrollIntoViewIfNeeded();
  const enabledBox = present(await equip.boundingBox(), 'bounding box');
  await page.mouse.click(enabledBox.x + enabledBox.width / 2, enabledBox.y + enabledBox.height / 2);
  await expect(control(night, 'status', { name: 'Equipped 1 / Cargo - / Hints on' })).toBeAttached();
});

test('the catalogue and large-text controls fit a 320 pixel viewport', async ({ page }) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 320, height: 844 });
  const { night } = await catalogue(page);
  await page.getByLabel('Larger text', { exact: true }).check();
  await page.getByLabel('Reduce motion', { exact: true }).check();
  await night.locator('canvas[id^="controls-"]').scrollIntoViewIfNeeded();
  await control(night, 'slider', { name: 'Signal strength' }).press('Home');
  await expect(control(night, 'slider', { name: 'Signal strength' })).toHaveInfo({ valueNow: 0 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
    true,
  );
  const canvas = present(await night.locator('canvas[id^="controls-"]').boundingBox(), 'bounding box');
  expect(canvas.width).toBeLessThanOrEqual(320);
  await control(night, 'button', { name: 'Open settings' }).press('Enter');
  const close = control(night, 'button', { name: 'Close settings' });
  await expect(close).toBeAttached();
  await close.press('Escape');
  await expect(control(night, 'button', { name: 'Open settings' })).toBeFocused();
});

test('the catalogue profile dialog edits native fields and preserves independent root state', async ({ page }) => {
  const { night, field } = await catalogue(page);
  await control(night, 'button', { name: 'Edit profile', exact: true }).press('Enter');
  const name = night.getByRole('textbox', { name: 'Player name', exact: true });
  await expect(name).toBeFocused();
  await expect(control(night, 'button', { name: 'Save profile', exact: true })).toBeDisabled();
  await name.fill('Mara');
  await night.getByRole('textbox', { name: 'Field notes', exact: true }).fill('Survey started.');
  const save = control(night, 'button', { name: 'Save profile', exact: true });
  await expect(save).toBeEnabled();
  await save.press('Enter');
  await expect(control(night, 'button', { name: 'Edit profile', exact: true })).toBeFocused();
  await control(night, 'button', { name: 'Edit profile', exact: true }).press('Enter');
  await expect(name).toHaveValue('Mara');
  await expect(night.getByRole('textbox', { name: 'Field notes', exact: true })).toHaveValue('Survey started.');
  await name.press('Escape');
  await expect(control(night, 'dialog', { name: 'Player profile', exact: true })).toHaveCount(0);
  await expect(control(night, 'button', { name: 'Edit profile', exact: true })).toBeFocused();
  await control(field, 'button', { name: 'Edit profile', exact: true }).press('Enter');
  await expect(field.getByRole('textbox', { name: 'Player name', exact: true })).toHaveValue('');
});
