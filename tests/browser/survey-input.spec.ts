import { control, test, expect } from '../controls.ts';
import type { mountSurvey } from '../../examples/kestrel-survey/src/main.tsx';

declare global {
  interface Window {
    survey: Awaited<ReturnType<typeof mountSurvey>>;
  }
}

test('movement stops when focus leaves the survey before keyup', async ({ page }) => {
  await page.goto('/tests/browser/survey-input.html');
  await expect(page.locator('#survey-stage')).toHaveAttribute('data-ready', 'true');
  const pause = control(page, 'button', { name: 'Pause survey', exact: true });
  await expect(pause).toBeAttached();
  const canvas = page.locator('#survey-ui');
  await canvas.focus();
  await expect(canvas).toBeFocused();
  await page.keyboard.down('w');
  const speed = () =>
    page.evaluate(() => {
      if (!window.survey) throw new Error('Survey stopped while mounting');
      const { game } = window.survey;
      game.tick(0.05);
      return game.read().speed;
    });
  expect(await speed()).toBeGreaterThan(0);
  await pause.focus();
  await expect(pause).toBeFocused();
  expect(await speed()).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Outside' }).focus();
  await page.keyboard.up('w');
  expect(await speed()).toBe(0);
});
