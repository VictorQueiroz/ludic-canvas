import { control, expect, test } from '../controls.ts';

test('indeterminate progress updates only moving native scroll tiles', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=progress');
  await expect(control(page, 'button', { name: 'Row 0', exact: true })).toBeAttached();
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
  const result = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.pause();
    const sample = (x: number, y: number) => {
      const tile = document.querySelector<HTMLCanvasElement>('[data-ludic-scroll-tile="0"]');
      if (!tile) throw new Error('Missing [data-ludic-scroll-tile="0"]');
      const scale = tile.width / 320;
      const context = tile.getContext('2d');
      if (!context) throw new Error('Missing 2d context');
      return [...context.getImageData(x * scale, y * scale, 1, 1).data];
    };
    c.root.frame(4000);
    const initial = sample(3, 4);
    const frame = c.root.frame(6000).nativeScroll;
    const middle = sample(160, 4);
    const repeated = c.root.frame(6000).nativeScroll;
    c.root.frame(7200);
    const ring = sample(20, 10);
    return { initial, middle, ring, moved: frame?.copiedTiles, idle: repeated?.copiedTiles, errors: c.errors };
  });
  expect(result.initial).toEqual([255, 0, 0, 255]);
  expect(result.middle).toEqual([255, 0, 0, 255]);
  expect(result.ring).toEqual([0, 255, 0, 255]);
  expect(result.moved).toBeGreaterThan(0);
  expect(result.idle).toBe(0);
  expect(result.errors).toEqual([]);
});
