import { control, test, expect } from '../controls.ts';

test('the shared native example works through the browser host', async ({ page }) => {
  await page.goto('/examples/portable/');
  const add = control(page, 'button', { name: 'Add one', exact: true });
  await expect(add).toBeEnabled();
  expect(
    await page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      if (!canvas) throw new Error('Missing canvas');
      canvas.style.marginLeft = '1100px';
      const box = canvas.getBoundingClientRect();
      const ui = window.portableUI;
      const event = new WheelEvent('wheel', { clientX: box.left + 50, clientY: box.top + 140 });
      const result = ui.isPointerOverUI(event);
      canvas.style.marginLeft = '';
      return result;
    }),
  ).toBe(true);
  await add.press('Enter');
  await expect.poll(() => page.evaluate(() => JSON.stringify(window.portableUI.inspect()))).toContain('Count: 1');
  await page.getByRole('textbox', { name: 'Your name' }).fill('Ada');
  await expect.poll(() => page.evaluate(() => JSON.stringify(window.portableUI.inspect()))).toContain('Hello, Ada.');
  await control(page, 'button', { name: 'Open dialog' }).press('Enter');
  const close = control(page, 'button', { name: 'Close dialog' });
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(close).toHaveCount(0);
  await page.evaluate(() => window.portableUI.destroy());
  await expect(page.getByRole('textbox', { name: 'Your name' })).toHaveCount(0);
});
