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

test('fractional nested clips retain full pixels and hit order on a long list', async ({ page }) => {
  await page.goto('/tests/browser/');
  const counts = await page.evaluate(async () => {
    const path = '/tests/support/culling-pixels.ts';
    const { cullingPixels } = (await import(path)) as typeof import('../support/culling-pixels.ts');
    return cullingPixels();
  });
  console.log('culled vs full quads and draw calls', counts);
  for (const [culled, full] of counts) expect(culled).toBeLessThan(full!);
});
