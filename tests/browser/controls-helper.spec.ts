import { control, expect, test } from '../controls.ts';

// What is painted can change between two questions of the helper, for example after a resize.
test('a press goes to the control that was found, also when others move in front of it', async ({ page }) => {
  await page.setContent('<canvas></canvas>');
  await page.evaluate(() => {
    let asked = 0;
    const pressed: string[] = [];
    let focused = 'nothing';
    const canvas = document.querySelector('canvas');
    canvas?.addEventListener('ludic-controls', (event) => {
      const list: unknown = event instanceof CustomEvent ? event.detail : undefined;
      if (!Array.isArray(list)) return;
      asked++;
      for (const label of asked < 2 ? ['Sites'] : ['Marker', 'Sites'])
        list.push({ role: 'button', label, x: 0, y: 0, width: 10, height: 10, focus: () => (focused = label) });
    });
    addEventListener('keydown', () => {
      pressed.push(focused);
      document.body.dataset['pressed'] = pressed.join();
    });
  });
  await control(page, 'button', { name: 'Sites', exact: true }).press('Enter');
  await expect(page.locator('body')).toHaveAttribute('data-pressed', 'Sites');
});
