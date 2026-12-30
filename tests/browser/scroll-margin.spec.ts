import { expect, test } from '@playwright/test';

for (const mode of ['native', 'canvas']) {
  test(`the final flow margin reaches the end of a ${mode} scroll region`, async ({ page }) => {
    await page.goto('/tests/browser/native-scrolling/?margin&kind=' + (mode === 'native' ? 'required' : 'canvas'));
    await expect(page.getByRole('button', { name: 'Row 0', exact: true })).toBeAttached();
    const observed = await page.evaluate(() => {
      const { root, scroll, errors } = (window as any).nativeScrolling;
      scroll.scrollTo(10000);
      root.frame();
      const viewport = document.querySelector<HTMLElement>('[data-ludic-scroll]');
      return { snapshot: scroll.getSnapshot(), scrollHeight: viewport?.scrollHeight ?? null, errors };
    });
    expect(observed.errors).toEqual([]);
    const { viewportWidth, viewportHeight } = observed.snapshot;
    const contentHeight = 200 * 40 + viewportWidth * 0.1;
    expect(observed.snapshot).toMatchObject({
      mode,
      contentHeight,
      maxOffset: contentHeight - viewportHeight,
      offset: contentHeight - viewportHeight,
    });
    expect(observed.scrollHeight).toBe(mode === 'native' ? contentHeight : null);
  });
}
