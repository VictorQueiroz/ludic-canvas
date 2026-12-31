import { expect, test } from '@playwright/test';
import { present } from '../../src/present.ts';
import { traceStartup } from './startup-trace.ts';

declare global {
  interface Window {
    /** Extra roots created by the ownership test. */
    scrollSecond: Awaited<ReturnType<Window['scrolling']['second']>>;
    scrollDuplicate: Awaited<ReturnType<Window['scrolling']['second']>>;
  }
}

test('scroll handles observe layout, clamp commands, reveal focus and disconnect on teardown', async ({ page }) => {
  await page.goto('/tests/browser/scroll/');
  await expect(page.locator('output')).toContainText('"connected":true');
  expect(await page.evaluate(() => window.scrolling.scroll.getSnapshot())).toMatchObject({
    offset: 0,
    viewportHeight: 240,
    contentHeight: 4000,
    maxOffset: 3760,
  });
  await page.evaluate(() => {
    const c = window.scrolling;
    c.scroll.scrollTo(9000);
    c.frame();
  });
  await expect(page.locator('output')).toContainText('"offset":3760');
  await page.evaluate(() => {
    const c = window.scrolling;
    c.root.focus('item-0');
    c.frame();
  });
  await expect(page.locator('output')).toContainText('"offset":0');
  const result = await page.evaluate(async () => {
    const c = window.scrolling;
    const before = c.events.length;
    c.scroll.scrollTo(500);
    c.scroll.scrollBy(100);
    c.frame();
    await Promise.resolve();
    const state = c.scroll.getSnapshot();
    const eventCount = c.events.length - before;
    c.root.destroy();
    return { state, eventCount, disconnected: c.scroll.getSnapshot(), errors: c.errors };
  });
  expect(result.state.offset).toBe(600);
  expect(result.eventCount).toBe(1);
  expect(result.disconnected.connected).toBe(false);
  expect(result.errors).toEqual([]);
  await expect(page.locator('[data-ludic-canvas]')).toHaveCount(0);
});

test('scroll subscriptions clean up and handles isolate roots and enforce ownership', async ({ page }) => {
  await page.goto('/tests/browser/scroll/');
  await expect(page.locator('output')).toContainText('"connected":true');
  await traceStartup(page);
  await page.evaluate(async () => {
    window.scrollSecond = await window.scrolling.second();
  });
  await expect.poll(() => page.evaluate(() => window.scrollSecond.scroll.getSnapshot().connected)).toBe(true);
  const state = await page.evaluate(() => {
    const c = window.scrolling;
    let notifications = 0;
    const unsubscribe = c.scroll.subscribe(() => notifications++);
    c.scroll.scrollTo(100);
    c.frame();
    unsubscribe();
    c.scroll.scrollTo(200);
    c.frame();
    return {
      notifications,
      first: c.scroll.getSnapshot().offset,
      second: window.scrollSecond.scroll.getSnapshot().offset,
    };
  });
  expect(state).toEqual({ notifications: 1, first: 200, second: 0 });
  await page.evaluate(async () => {
    window.scrollDuplicate = await window.scrolling.second(true);
  });
  await expect.poll(() => page.evaluate(() => window.scrolling.errors.join(' '))).toContain('only one ScrollArea');
  await page.evaluate(() => {
    const c = window.scrolling;
    window.scrollSecond.root.destroy();
    window.scrollDuplicate.root.destroy();
    c.root.destroy();
  });
  await expect(page.locator('[data-ludic-canvas]')).toHaveCount(0);
});

test('a horizontal region inside a vertical one takes only its own direction', async ({ page, isMobile }) => {
  await page.goto('/tests/browser/scroll/?row');
  await expect(page.locator('output')).toContainText('"connected":true');
  const offsets = () =>
    page.evaluate(() => {
      const { frame, row, scroll } = window.scrolling;
      frame();
      return [row.getSnapshot().offset, scroll.getSnapshot().offset];
    });
  expect(await page.evaluate(() => window.scrolling.row.getSnapshot())).toMatchObject({
    axis: 'horizontal',
    mode: 'canvas',
    contentWidth: 1600,
  });
  const box = present(await page.locator('canvas').boundingBox(), 'canvas box');
  if (!isMobile) {
    await page.mouse.move(box.x + 40, box.y + 40);
    await page.mouse.wheel(120, 4);
    await expect.poll(offsets).toEqual([120, 0]);
    await page.mouse.wheel(2, 30);
    await expect.poll(offsets).toEqual([120, 30]);
  }
  // A focused card far along the row is brought into view on both axes.
  await page.evaluate(() => {
    window.scrolling.row.scrollTo(0);
    window.scrolling.scroll.scrollTo(90);
  });
  await expect.poll(offsets).toEqual([0, 90]);
  await page.evaluate(() => window.scrolling.root.focus('card-10'));
  await expect.poll(async () => (await offsets())[1]).toBe(0);
  const revealed = (await offsets())[0];
  expect(revealed).toBeGreaterThan(0);
  expect(revealed).toBeLessThanOrEqual(800);
  await page.keyboard.press('ArrowRight');
  await expect.poll(offsets).toEqual([present(revealed, 'offset') + 48, 0]);
  expect(await page.evaluate(() => window.scrolling.errors)).toEqual([]);
});
