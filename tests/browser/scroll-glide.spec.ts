import { expect, test } from '@playwright/test';
import { panTouch } from './touch-pan.ts';

for (const kind of [
  'release',
  'focus',
  'focus-on-hover',
  'focus-on-start',
  'focus-on-move',
  'focus-on-release',
  'stale',
  'reduced',
  'default',
  'native',
]) {
  test(`trusted touch scroll ownership: ${kind}`, async ({ page, browserName, isMobile }) => {
    test.skip(browserName !== 'chromium' || !isMobile, 'Trusted touch drags require the mobile Chromium project.');
    const native = kind === 'native';
    const params = new URLSearchParams({ kind: native ? 'required' : 'canvas' });
    if (kind !== 'default') params.set('coast', '');
    if (kind.startsWith('focus-on-')) params.set(kind, '');
    if (kind === 'reduced') params.set('reduced', '');
    await page.goto('/tests/browser/native-scrolling/?' + params);
    await expect(page.getByRole('button', { name: 'Row 0', exact: true })).toBeAttached();
    if (native) {
      const viewport = page.locator('[data-ludic-scroll]');
      await panTouch(page, viewport, 160);
      expect(
        await viewport.evaluate((el) => {
          const { root, scroll } = (window as any).nativeScrolling;
          const before = el.scrollTop;
          root.frame();
          const snapshot = scroll.getSnapshot();
          return before > 50 && snapshot.mode === 'native' && snapshot.offset === before && el.scrollTop === before;
        }),
      ).toBe(true);
      return;
    }
    const start = await page.evaluate(() => {
      (window as any).nativeScrolling.pause();
      return Date.now() / 1000;
    });
    // Set input timestamps independently of transport delays. Drive rendering only after delivery.
    const session = await page.context().newCDPSession(page);
    try {
      for (let i = 0; i <= 5; i++)
        await session.send('Input.dispatchTouchEvent', {
          type: i ? 'touchMove' : 'touchStart',
          touchPoints: [{ x: 130, y: 180 - i * 20, id: 1 }],
          timestamp: start + i * 0.01,
        });
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
        timestamp: start + (kind === 'stale' ? 0.25 : 0.06),
      });
    } finally {
      await session.detach();
    }
    if (kind.startsWith('focus')) {
      // The live offset is 100, so this row needs no corrective scroll.
      const item = page.getByRole('button', { name: 'Row 4', exact: true });
      if (kind === 'focus') await item.focus();
      await expect(item).toBeFocused();
    }
    const result = await page.evaluate(() => {
      const { root, scroll, errors } = (window as any).nativeScrolling;
      const now = performance.now();
      root.frame(now);
      root.frame(now + 250);
      return { offset: scroll.getSnapshot().offset, errors };
    });
    expect(result.errors).toEqual([]);
    if (kind === 'release') expect(result.offset).toBeGreaterThan(200);
    else expect(result.offset).toBeCloseTo(100);
    await expect(page.getByRole('button', { name: /selected/ })).toHaveCount(0);
  });
}
