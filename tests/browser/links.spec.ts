import { present } from '../../src/present.ts';
import { control, expect, test, type Page } from '../controls.ts';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/browser/input/');
  await expect(page.locator('output')).toHaveText('map');
  await page.evaluate(() => window.routing.render('links'));
  await expect(page.locator('output')).toHaveText('links');
});

test('anchors activate once, respect cancellation and leave Space alone', async ({ page }) => {
  const read = control(page, 'link', { name: 'Read' });
  const stage = page.locator('#stage');
  await expect(control(page, 'heading', { name: 'Contents', level: 2 })).toHaveCount(1);
  await expect(read).toHaveInfo({ href: '#cancelled' });
  await read.click();
  await expect(stage).toHaveAttribute('data-presses', '1');
  await read.focus();
  await page.keyboard.press('Space');
  await expect(stage).toHaveAttribute('data-presses', '1');
  await page.keyboard.press('Enter');
  await expect(stage).toHaveAttribute('data-presses', '2');
  expect(new URL(page.url()).hash).toBe('');
  await page.keyboard.press('Tab');
  await expect(control(page, 'link', { name: 'Next' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#next$/);
});

test('middle click opens the destination without calling the application', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Background tab creation depends on the browser and platform');
  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    control(page, 'link', { name: 'Read' }).click({ button: 'middle' }),
  ]);
  try {
    await expect(tab).toHaveURL(/#cancelled$/);
    await expect(page.locator('#stage')).not.toHaveAttribute('data-presses', /.+/);
  } finally {
    await tab.close();
  }
});

// Observe the click that the browser would follow, then keep it from opening a tab.
const watchClicks = (page: Page) =>
  page.evaluate(() => {
    document.addEventListener('click', (e) => {
      if (!(e.target instanceof HTMLAnchorElement) || e.defaultPrevented) return;
      const keys = (['metaKey', 'shiftKey', 'ctrlKey'] as const).filter((key) => e[key]);
      document.body.dataset.click = `${e.target.hash} ${keys.join()}`;
      e.preventDefault();
    });
  });

test('a middle click opens a link in a browser-scrolled region', async ({ page }) => {
  await page.evaluate(() => window.routing.render('links-native'));
  await expect(page.locator('output')).toHaveText('links-native');
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
  await watchClicks(page);
  await control(page, 'link', { name: 'Page' }).click({ button: 'middle' });
  await expect(page.locator('body')).toHaveAttribute('data-click', '#page metaKey,ctrlKey');
});

test('modified clicks, middle clicks and modified Enter open the link as the browser does, without pressing it', async ({
  page,
}) => {
  const read = control(page, 'link', { name: 'Read' });
  await watchClicks(page);
  const body = page.locator('body');
  for (const [modifier, key] of [
    ['Meta', 'metaKey'],
    ['Shift', 'shiftKey'],
  ] as const) {
    await read.click({ modifiers: [modifier] });
    await expect(body).toHaveAttribute('data-click', `#cancelled ${key}`);
    await page.evaluate(() => delete document.body.dataset.click);
    await read.press(`${modifier}+Enter`);
    await expect(body).toHaveAttribute('data-click', `#cancelled ${key}`);
  }
  await read.click({ button: 'middle' });
  await expect(body).toHaveAttribute('data-click', '#cancelled metaKey,ctrlKey');
  await expect(page.locator('#stage')).not.toHaveAttribute('data-presses', /.+/);
});

test('release outside cancels and a modal removes the background destination', async ({ page }) => {
  const read = control(page, 'link', { name: 'Read' });
  await read.hover();
  await page.mouse.down();
  await page.mouse.move(300, 260);
  await page.mouse.up();
  await expect(page.locator('#stage')).not.toHaveAttribute('data-presses', /.+/);
  expect(new URL(page.url()).hash).toBe('');
  await page.evaluate(() => window.routing.render('links-modal'));
  await expect(page.locator('output')).toHaveText('links-modal');
  await expect(control(page, 'link')).toHaveCount(0);
});

test('canvas clipping and later blockers bound the anchor without swallowing wheel input', async ({
  page,
  browserName,
  isMobile,
}) => {
  await page.evaluate(() => window.routing.render('links-scroll'));
  await expect(page.locator('output')).toHaveText('links-scroll');
  const link = control(page, 'link', { name: 'Page' });
  const at = async (x: number, y: number) => {
    await link.hover({ position: { x, y } });
    return page.locator('canvas').evaluate((canvas) => canvas.style.cursor === 'pointer');
  };
  expect([await at(10, 10), await at(60, 10), await at(60, 100)]).toEqual([false, true, false]);
  // Playwright has no wheel for mobile WebKit, and neither does a phone.
  if (browserName === 'webkit' && isMobile) return;
  await link.hover({ position: { x: 60, y: 10 } });
  await page.mouse.wheel(0, 150);
  await expect.poll(() => page.evaluate(() => window.routing.outer.getSnapshot().offset)).toBeGreaterThan(0);
});

test('something in front that ignores presses leaves the link clickable', async ({ page }) => {
  await control(page, 'link', { name: 'Next' }).click();
  await expect(page).toHaveURL(/#next$/);
});

test.describe('controls in a browser-scrolled region', () => {
  test.beforeEach(async ({ page }) => {
    await page.evaluate(() => window.routing.render('native-rows'));
    await expect(page.locator('output')).toHaveText('native-rows');
    await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
  });

  test('are pressed only when the press also began on them', async ({ page }) => {
    const first = control(page, 'button', { name: 'First' });
    const from = present(await control(page, 'button', { name: 'Open' }).boundingBox(), 'row box');
    const to = present(await first.boundingBox(), 'row box');
    await page.mouse.move(from.x + 20, from.y + 20);
    await page.mouse.down();
    await page.mouse.move(to.x + 20, to.y + 20, { steps: 3 });
    await page.mouse.up();
    await first.click();
    await expect(page.locator('#stage')).toHaveAttribute('data-rows', 'first');
  });

  test('get the focus back from a dialog that pressing them opened', async ({ page }) => {
    const open = control(page, 'button', { name: 'Open' });
    await open.focus();
    await expect(open).toBeFocused();
    await open.click();
    await control(page, 'button', { name: 'Close' }).click();
    await expect(page.locator('#stage')).toHaveAttribute('data-rows', 'open close');
    await expect(open).toBeFocused();
  });
});

test('Tab goes on from a control that only the application can focus', async ({ page }) => {
  await page.evaluate(() => window.routing.render('tab-order'));
  await expect(page.locator('output')).toHaveText('tab-order');
  const focus = () => page.evaluate(() => window.routing.root.focus('Three'));
  const button = (name: string) => control(page, 'button', { name });
  expect(await focus()).toBe(true);
  await page.keyboard.press('Tab');
  await expect(button('Four')).toBeFocused();
  expect(await focus()).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect(button('Two')).toBeFocused();
});
