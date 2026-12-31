import { expect, test, type Page } from '@playwright/test';

/** Laid-out width of the first text node, read from the untyped inspection tree. */
function firstTextWidth(page: Page) {
  return page.evaluate(() => {
    const child = (node: unknown): unknown =>
      typeof node === 'object' && node && 'c' in node && Array.isArray(node.c) ? node.c[0] : undefined;
    const text = child(child(window.typography.root.inspect()));
    if (typeof text !== 'object' || !text || !('box' in text) || !Array.isArray(text.box))
      throw new Error('Missing laid-out text');
    const width: unknown = text.box[2];
    return width;
  });
}

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/browser/typography/');
  await expect(page.locator('#status')).toContainText('"textWidth":40');
});
test('fallback changes Yoga measurement and uses the fallback atlas for glyphs and shadows', async ({ page }) => {
  expect(await firstTextWidth(page)).toBe(22);
  const pixel = await page.evaluate(() => {
    const { gl, canvas } = window.typography;
    const value = new Uint8Array(4);
    gl.readPixels(30, canvas.height - 43, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, value);
    return [...value];
  });
  expect(pixel).toEqual([255, 255, 255, 255]);
  await page.evaluate(() => window.typography.render(false));
  await expect(page.locator('#status')).toContainText('"textWidth":36');
  await expect(page.locator('#status')).toContainText('"codePoint":937');
  await page.evaluate(() => window.typography.render(true, false));
  await expect(page.locator('#status')).toContainText('"textWidth":40');
  expect(await firstTextWidth(page)).toBe(24);
  await expect(page.locator('#status')).toContainText('"errors":[]');
});
test('font atlas recovery retains fallback selection and layout', async ({ page }) => {
  await page.evaluate(() => window.typography.contextLoss.loseContext());
  await expect(page.locator('#status')).toContainText('"contextLost":true');
  await page.evaluate(() => window.typography.contextLoss.restoreContext());
  await expect(page.locator('#status')).toContainText('"restored":1');
  await expect(page.locator('#status')).toContainText('"contextLost":false');
  await expect(page.locator('#status')).toContainText('"textWidth":40');
  await expect(page.locator('#status')).toContainText('"diagnostics":[]');
  await expect(page.locator('#status')).toContainText('"errors":[]');
});

test('a throwing diagnostic callback reaches onError and leaves rendering usable', async ({ page }) => {
  const uncaught: string[] = [];
  page.on('pageerror', (error) => uncaught.push(error.message));
  await page.evaluate(() => {
    window.typography.failDiagnosticCallback();
    window.typography.render(false);
  });
  await expect(page.locator('#status')).toContainText('"errors":["Error: Diagnostic callback failed"]');
  await expect(page.locator('#status')).toContainText('"textWidth":36');
  await page.evaluate(() => window.typography.render(true));
  await expect(page.locator('#status')).toContainText('"textWidth":40');
  expect(uncaught).toEqual([]);
});

test('one atlas run maps scaled hits and copy ranges through embedded NUL', async ({ page }) => {
  await page.goto('/tests/browser/typography/');
  const result = await page.evaluate(async () => {
    const path = '/tests/support/text-corpus.ts';
    const { atlasProbe } = (await import(path)) as typeof import('../support/text-corpus.ts');
    const fonts = '/src/gfx/font.ts';
    const { validateFontMetrics } = (await import(fonts)) as typeof import('../../src/gfx/font.ts');
    return atlasProbe(validateFontMetrics(await (await fetch('/assets/default-font.json')).json()));
  });
  expect(result[2]?.copy).toBe('A\0B');
  expect(result[4]?.copy).toBe('A😀B');
  expect(result[7]?.lines).toBe(3);
});

test('retains atlas runs without changing glyph order or selection layers', async ({ page, browserName }) => {
  await page.goto('/tests/browser/');
  const result = await page.evaluate(async () => {
    const path = '/tests/support/atlas-pixels.ts';
    const { atlasPixels } = (await import(path)) as typeof import('../support/atlas-pixels.ts');
    return atlasPixels();
  });
  console.log('atlas run', result);
  if (browserName === 'chromium') expect(result.restored).toBe(true);
  expect(result.uploads).toBe(result.restored ? 2 : 1);
});
