import { test, expect } from '@playwright/test';

const site = 'http://127.0.0.1:6174';
test('documentation paints text and code while keeping real links, selection and focus', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Pixel checks use Chromium with SwiftShader');
  await page.goto(site + '/guide/');
  const heading = page.locator('main h1');
  await expect(heading.locator('canvas')).toBeAttached();
  expect(
    await heading.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Missing 2d context');
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels.some((alpha, i) => i % 4 === 3 && alpha > 100);
    }),
  ).toBe(true);
  await page.locator('.learning-path a').first().click();
  await expect(page).toHaveURL(/#project-init$/);
  const code = page.locator('#project-init pre code').first();
  await code.scrollIntoViewIfNeeded();
  await expect(code.locator('canvas')).toBeAttached();
  const source = await code.textContent();
  expect(
    await code.evaluate((node) => {
      const selection = getSelection();
      if (!selection) throw new Error('Missing document selection');
      selection.selectAllChildren(node);
      return selection.toString();
    }),
  ).toBe(source);
  await page.locator('#project-init [data-copy-code]').first().focus();
  await expect(page.locator('#project-init [data-copy-code]').first()).toBeFocused();
  await page.goto(site + '/api/#UIOptions');
  await expect(page.locator('#UIOptions h2 canvas')).toBeAttached();
});

test('documentation remains readable without a GPU', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await page.goto(site + '/guide/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('main h1 canvas')).toHaveCount(0);
  await expect(page.locator('main h1')).not.toHaveCSS('-webkit-text-fill-color', 'rgba(0, 0, 0, 0)');
});

test('changing text at the same dimensions repaints rather than hiding the new label', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Exercise a painted heading');
  await page.goto(site + '/guide/');
  const heading = page.locator('main h1');
  await expect(heading.locator('canvas')).toBeAttached();
  await heading.evaluate((el) => {
    el.style.height = el.getBoundingClientRect().height + 'px';
    el.textContent = 'Updated heading';
  });
  await expect(heading.locator('canvas')).toBeAttached();
  await heading.evaluate((el) => {
    if (!el.firstChild) throw new Error('Missing heading text');
    el.firstChild.textContent = 'Uncovered ✓';
  });
  await expect(heading).not.toHaveAttribute('data-ink', '');
});
