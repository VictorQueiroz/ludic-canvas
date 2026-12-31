import { test, expect } from '@playwright/test';
import { present } from '../../src/present.ts';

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
  for (const [culled, full] of counts) expect(culled).toBeLessThan(present(full, 'full'));
});

test('retained resources respect budgets, invalidation and sibling lifetimes', async ({ page }) => {
  await page.goto('/tests/browser/');
  const metrics = await page.evaluate(async () => {
    const path = '/tests/support/resource-probe.ts';
    const { resourceProbe } = (await import(path)) as typeof import('../support/resource-probe.ts');
    return resourceProbe();
  });
  console.log('resource pressure', metrics);
  expect(metrics).toMatchObject({ peak: 32, bytes: 0, fallbacks: 1 });
  expect(metrics.evictions).toBe(metrics.uploads);
});
test('stalled consumer retains order with at most three live recordings', async ({ page }) => {
  await page.goto('/tests/browser/');
  const result = await page.evaluate(async () => {
    const path = '/tests/support/mailbox-probe.ts';
    const { mailboxProbe } = (await import(path)) as typeof import('../support/mailbox-probe.ts');
    return mailboxProbe(88);
  });
  console.log('stalled consumer', result);
  expect(result.delivered).toBe(1024);
  expect(result.peak).toBe(3);
});

for (const [api, optional] of [
  ['webgl', false],
  ['webgl', true],
  ['webgl2', true],
] as const) {
  test('flat recording ' + api + ' optional extensions ' + optional, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Exercises Chromium WebGL context loss');
    await page.goto('/tests/browser/');
    const frames = await page.evaluate(
      async ([name, extensions]) => {
        const path = '/tests/support/webgl-replay.ts';
        const { webglReplay } = (await import(path)) as typeof import('../support/webgl-replay.ts');
        return webglReplay(name, extensions);
      },
      [api, optional] as const,
    );
    expect(frames).toHaveLength(6);
    expect(present(frames[1], 'frames entry').bytes).toBeLessThan(present(frames[0], 'frames entry').bytes);
    console.log(api, optional, frames);
  });
}
