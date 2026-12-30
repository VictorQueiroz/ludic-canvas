import { expect, test } from '@playwright/test';

test('documentation copy controls address their own code and caption', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(text: string) {
          (window as any).copied = text;
        },
      },
    });
  });
  await page.goto('http://127.0.0.1:6174/guide/');
  const blocks = page.locator('figure.code-block');
  await expect(blocks.nth(1).locator('[data-copy-code]')).toBeVisible();
  const ids = await blocks.evaluateAll((figures) =>
    figures.map((figure) => {
      const id = figure.querySelector('button')!.getAttribute('aria-controls')!;
      const pre = document.getElementById(id)!;
      const caption = document.getElementById(pre.getAttribute('aria-labelledby')!)!;
      return pre === figure.querySelector('pre') && caption === figure.querySelector('.code-title') ? id : '';
    }),
  );
  expect(ids).not.toContain('');
  expect(new Set(ids).size).toBe(ids.length);
  for (const block of [blocks.first(), blocks.last()]) {
    const text = await block.locator('pre code').textContent();
    expect(text).toBeTruthy();
    await block.locator('[data-copy-code]').click();
    await expect.poll(() => page.evaluate(() => (window as any).copied)).toBe(text);
  }
});
