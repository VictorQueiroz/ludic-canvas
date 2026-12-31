import { expect, test } from '@playwright/test';

test('native tile effects share the scaled phase and stop repainting under reduction', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=loop-clock');
  await expect(page.locator('[data-ludic-scroll-tile="0"]')).toBeAttached();
  const samples = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.pause();
    const sample = (time: number) => {
      const copied = c.root.frame(time).nativeScroll?.copiedTiles;
      if (copied === undefined) throw new Error('Missing native scroll info');
      const tile = document.querySelector<HTMLCanvasElement>('[data-ludic-scroll-tile="0"]');
      if (!tile) throw new Error('Missing [data-ludic-scroll-tile="0"]');
      const dpr = tile.width / 320;
      const context = tile.getContext('2d');
      if (!context) throw new Error('Missing 2d context');
      const row = context.getImageData(0, Math.floor(18 * dpr), tile.width, 1).data;
      const channel = (x: number, i: number) => row[Math.floor(x * dpr) * 4 + i] ?? NaN;
      return {
        copied,
        red: channel(20, 0),
        green: channel(92, 1),
        blue: Array.from({ length: 40 }, (_, i) => channel(160 + i, 2)),
      };
    };
    const setScale = (animationScale: number) =>
      c.root.setMotion({ duration: 100, curve: [0, 0, 1, 1], reducedMotion: false, animationScale });
    setScale(1);
    const first = sample(1234);
    setScale(2);
    const matched = sample(2468);
    const moved = sample(3468);
    c.root.setReducedMotion(true);
    const frozen = sample(3500);
    const idle = sample(4000);
    c.root.setReducedMotion(false);
    setScale(0);
    sample(4500);
    const zero = sample(5000);
    return { first, matched, moved, frozen, idle, zero, errors: c.errors };
  });
  const { first, matched, moved, frozen, idle, zero } = samples;
  expect(first.red).toBeGreaterThan(0);
  expect(first.green).toBeGreaterThan(0);
  expect(first.blue.some((v) => v > 180)).toBe(true);
  expect(matched.red).toBe(first.red);
  expect(matched.green).toBe(first.green);
  expect(matched.blue).toEqual(first.blue);
  expect(moved.blue).not.toEqual(matched.blue);
  expect(frozen.red).toBe(255);
  expect(idle.copied).toBe(0);
  expect(zero.copied).toBe(0);
  expect(samples.errors).toEqual([]);
});
