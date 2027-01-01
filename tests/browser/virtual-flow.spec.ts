import { control, expect, test } from '../controls.ts';
import { decodeScreenshot } from './rendered-pixels.ts';
import { present } from '../../src/present.ts';

for (const mode of ['canvas', 'native']) {
  test(mode + ' measured reading window aligns on the first frame and keeps nested controls', async ({ page }) => {
    await page.goto('/tests/browser/virtual-flow/?' + mode);
    const list = control(page, 'list', { name: 'Reading' });
    const first = control(page, 'button', { name: 'Visit 50000', exact: true });
    await expect(first).toBeAttached();
    expect(present(await first.boundingBox()).y).toBeCloseTo(100, 0);
    const rows = await control(page, 'listitem').all();
    expect(rows.find(({ positionInSet }) => positionInSet === 50001)?.setSize).toBe(100000);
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
    const target = control(page, 'button', { name: 'Visit 90000', exact: true });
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
    // Firefox keeps native offsets in single precision, and half a pixel at six million is rounded more than once. So
    // look at where the row is painted: its 40 pixels should end at 33.
    const { y, height } = await target.boundingBox();
    const clip = { x: 100, y: 0, width: 1, height: 60 };
    const { pixels, channels } = decodeScreenshot(await page.screenshot({ clip, scale: 'css' }));
    let end = 0;
    while (end < clip.height && (pixels[end * channels] ?? 255) < 136) end++;
    expect(Math.abs(end - 33)).toBeLessThanOrEqual(mode === 'native' ? 1 : 0);
    expect(Math.abs(y + height - end)).toBeLessThan(1);
    expect(
      await page.evaluate(() => {
        const { root, handle, errors } = window.flow;
        root.destroy();
        return { errors, connected: handle.scroll.getSnapshot().connected };
      }),
    ).toEqual({ errors: [], connected: false });
  });
}
