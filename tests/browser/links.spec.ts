import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/browser/input/');
  await expect(page.locator('output')).toHaveText('map');
  await page.evaluate(() => window.routing.render('links'));
  await expect(page.locator('output')).toHaveText('links');
});

test('anchors activate once, respect cancellation and leave Space alone', async ({ page }) => {
  const read = page.getByRole('link', { name: 'Read' });
  const stage = page.locator('#stage');
  await expect(page.getByRole('heading', { name: 'Contents', level: 2 })).toHaveCount(1);
  await expect(read).toHaveAttribute('href', '#cancelled');
  await read.click();
  await expect(stage).toHaveAttribute('data-presses', '1');
  await read.focus();
  await page.keyboard.press('Space');
  await expect(stage).toHaveAttribute('data-presses', '1');
  await page.keyboard.press('Enter');
  await expect(stage).toHaveAttribute('data-presses', '2');
  expect(new URL(page.url()).hash).toBe('');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Next' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#next$/);
});

test('middle click opens the destination without calling the application', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Background tab creation depends on the browser and platform');
  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('link', { name: 'Read' }).click({ button: 'middle' }),
  ]);
  try {
    await expect(tab).toHaveURL(/#cancelled$/);
    await expect(page.locator('#stage')).not.toHaveAttribute('data-presses', /.+/);
  } finally {
    await tab.close();
  }
});

test('modified and auxiliary clicks and the context menu reach the native link uncancelled', async ({ page }) => {
  const read = page.getByRole('link', { name: 'Read' });
  // Observe after the mirror, then suppress browser UI in the test only.
  await page.evaluate(() => {
    for (const type of ['click', 'auxclick', 'contextmenu']) {
      document.addEventListener(type, (e) => {
        if (e.target instanceof HTMLAnchorElement && !e.defaultPrevented) document.body.dataset[type] = 'native';
        e.preventDefault();
      });
    }
  });
  for (const modifier of ['Meta', 'Shift', 'Control'] as const) {
    await read.click({ modifiers: [modifier] });
    await expect(page.locator('body[data-click],body[data-contextmenu]')).toHaveCount(1);
    await page.evaluate(() => {
      delete document.body.dataset.click;
      delete document.body.dataset.contextmenu;
    });
  }
  await read.click({ button: 'middle' });
  await expect(page.locator('body')).toHaveAttribute('data-auxclick', 'native');
  await read.click({ button: 'right' });
  await expect(page.locator('body')).toHaveAttribute('data-contextmenu', 'native');
  await expect(page.locator('#stage')).not.toHaveAttribute('data-presses', /.+/);
});

test('release outside cancels and a modal removes the background destination', async ({ page }) => {
  const read = page.getByRole('link', { name: 'Read' });
  await read.hover();
  await page.mouse.down();
  await page.mouse.move(300, 260);
  await page.mouse.up();
  await expect(page.locator('#stage')).not.toHaveAttribute('data-presses', /.+/);
  expect(new URL(page.url()).hash).toBe('');
  await page.evaluate(() => window.routing.render('links-modal'));
  await expect(page.locator('output')).toHaveText('links-modal');
  await expect(page.getByRole('link')).toHaveCount(0);
  await expect(page.locator('#stage a[href]')).toHaveCount(0);
});

test('canvas clipping and later blockers bound the anchor without swallowing wheel input', async ({
  page,
  browserName,
  isMobile,
}) => {
  await page.evaluate(() => window.routing.render('links-scroll'));
  await expect(page.locator('output')).toHaveText('links-scroll');
  const link = page.getByRole('link', { name: 'Page' });
  const hits = await link.evaluate((anchor) => {
    const { left, top } = anchor.getBoundingClientRect();
    return [
      [10, 10],
      [60, 10],
      [60, 100],
    ].map(([x = 0, y = 0]) => document.elementFromPoint(left + x, top + y) === anchor);
  });
  expect(hits).toEqual([false, true, false]);
  // Playwright has no wheel for mobile WebKit, and neither does a phone.
  if (browserName === 'webkit' && isMobile) return;
  await link.hover({ position: { x: 60, y: 10 } });
  await page.mouse.wheel(0, 150);
  await expect.poll(() => page.evaluate(() => window.routing.outer.getSnapshot().offset)).toBeGreaterThan(0);
});

test('something in front that ignores presses leaves the link clickable', async ({ page }) => {
  await page.getByRole('link', { name: 'Next' }).click();
  await expect(page).toHaveURL(/#next$/);
});
