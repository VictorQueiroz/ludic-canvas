import { test, expect } from '@playwright/test';

test('one changed panel replays both siblings with matching WebGL pixels', async ({ page }) => {
  await page.goto('/tests/browser/');
  const results = await page.evaluate(async () => {
    const path = '/tests/support/range-pixels.ts';
    const { rangePixels } = (await import(path)) as typeof import('../support/range-pixels.ts');
    return rangePixels();
  });
  expect(results).toEqual([
    [460, 1],
    [196, 3],
  ]);
});
