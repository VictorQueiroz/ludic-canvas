import { expect, test } from '@playwright/test';
import { present } from '../../src/present.ts';

for (const mode of ['canvas', 'native']) {
  test(mode + ' measured reading window aligns on the first frame and keeps nested controls', async ({ page }) => {
    await page.goto('/tests/browser/virtual-flow/?' + mode);
    const list = page.getByRole('list', { name: 'Reading' });
    const first = list.getByRole('button', { name: 'Visit 50000', exact: true });
    await expect(first).toBeAttached();
    expect(present(await first.boundingBox()).y).toBeCloseTo(100, 0);
    const row = list.locator('[role="listitem"][aria-posinset="50001"]');
    await expect(row).toHaveAttribute('aria-posinset', '50001');
    await expect(row).toHaveAttribute('aria-setsize', '100000');
    expect(await page.evaluate(() => window.flow.first.profile?.mountedNodes)).toBeLessThan(250);
    expect(await page.evaluate(() => window.flow.handle.scroll.getSnapshot().mode)).toBe(mode);
    const selected = await page.evaluate(() => {
      const selection = window.flow.root.selection;
      selection?.selectAll();
      const text = selection?.text();
      selection?.clear();
      return text;
    });
    expect(selected).toContain('Entry 49999:');
    expect(selected).toContain('Entry 50001:');
    expect(selected).not.toContain('Entry 1:');
    await first.focus();
    await page.evaluate(() => {
      const { handle, root } = window.flow;
      handle.scrollToKey(90000, 'start');
      root.frame();
    });
    await expect(first).toBeFocused();
    const target = list.getByRole('button', { name: 'Visit 90000', exact: true });
    expect(present(await target.boundingBox()).y).toBeCloseTo(0, 0);
    await target.focus();
    await page.evaluate(() => {
      const { handle, root } = window.flow;
      handle.scroll.scrollBy(7);
      root.frame();
      const canvas = document.querySelector('canvas');
      if (!canvas) throw new Error('Missing canvas');
      canvas.style.width = '200px';
      root.setTextScale(1.5);
      root.frame();
    });
    await expect(first).toHaveCount(0);
    // Firefox keeps native offsets in single precision: half a pixel at six million, rounded more than once.
    const { y } = present(await target.boundingBox());
    expect(Math.abs(y + 7)).toBeLessThan(mode === 'native' ? 1 : 0.5);
    expect(
      await page.evaluate(() => {
        const { root, handle, errors } = window.flow;
        root.destroy();
        return { errors, connected: handle.scroll.getSnapshot().connected };
      }),
    ).toEqual({ errors: [], connected: false });
  });
}
