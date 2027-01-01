import { existsSync } from 'node:fs';
import { test, expect } from '@playwright/test';
const path = process.env.LUDIC_LANES_WASM ?? 'build/platform/wasm/lanes.wasm';
for (const mode of ['inline', 'worker', 'blocked']) {
  test('portable lanes: ' + mode, async ({ page }) => {
    test.skip(
      process.env.LUDIC_LANES_WASM === undefined && !existsSync(path),
      'Build with npm run platform:test first',
    );
    await page.route('**/lanes.wasm', (route) => route.fulfill({ path, contentType: 'application/wasm' }));
    await page.goto('/tests/lanes/?' + mode);
    const body = page.locator('body[data-done]');
    await body.waitFor({ state: 'attached' });
    expect(await body.textContent()).toBe('passed');
  });
}
