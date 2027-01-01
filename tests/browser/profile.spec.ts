import { control, expect, test } from '../controls.ts';
import { present } from '../../src/present.ts';

test('frame profiling is opt-in and reports finite stage times and retained/submitted counts', async ({ page }) => {
  await page.goto('/tests/browser/');
  await expect(control(page, 'button', { name: 'Below', exact: true })).toBeAttached();
  expect(await page.evaluate(() => window.contract.state.profile)).toBeUndefined();
  await page.goto('/tests/browser/?profile');
  await expect(control(page, 'button', { name: 'Below', exact: true })).toBeAttached();
  const frame = await page.evaluate(() => window.contract.state);
  const { layoutMs, readLayoutMs, paintMs, inputMs, totalMs, mountedNodes, paintedNodes, submittedQuads } = present(
    frame.profile,
    'frame profile',
  );
  for (const value of [layoutMs, readLayoutMs, paintMs, inputMs, totalMs]) {
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
  }
  expect(totalMs).toBeGreaterThanOrEqual(layoutMs + readLayoutMs + paintMs + inputMs - 0.001);
  expect(mountedNodes).toBeGreaterThan(4);
  expect(paintedNodes).toBeGreaterThan(4);
  expect(paintedNodes).toBeLessThanOrEqual(mountedNodes);
  expect(submittedQuads).toBeGreaterThan(0);
});
