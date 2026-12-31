import { test, expect } from '@playwright/test';
import { decodeScreenshot, screenshotColors } from './rendered-pixels.ts';
import { present } from '../../src/present.ts';
test.beforeEach(async ({ page }) => {
  await page.goto('http://127.0.0.1:6174/3d/');
  // Starting the 3D scene and its interface covers a cold load and shader
  // compilation in software. Later waits measure single interactions.
  await expect(page.locator('#survey-stage')).toHaveAttribute('data-ready', 'true', { timeout: 20000 });
  await expect(page.getByRole('button', { name: 'Pause survey', exact: true })).toBeAttached({ timeout: 10000 });
});
test('a Three.js world and custom canvas controls complete a full survey', async ({ page }) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  expect(
    await page
      .locator('#survey-world')
      .evaluate((canvas) => Boolean((canvas as HTMLCanvasElement).getContext('webgl2'))),
  ).toBe(true);
  await expect(page.locator('#survey-stats')).toContainText('2 font families');
  // Software-rendered CI uses the real low-power control; rendering quality
  // and the default scene are also covered by the other browser cases.
  await page.getByRole('button', { name: 'Open survey settings', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Close panel', exact: true })).toBeFocused();
  await page.getByRole('switch', { name: 'Toggle low power rendering', exact: true }).press('Space');
  await page.keyboard.press('Escape');
  const names = ['Basalt Rise', 'Amber Shelf', 'Echo Spire'];
  for (const [index, name] of names.entries()) {
    if (index) {
      await page.getByRole('button', { name: 'Select next survey site', exact: true }).press('Enter');
    }
    await page.getByRole('button', { name: `Navigate to ${name}`, exact: true }).press('Enter');
    const collect = page.getByRole('button', { name: `Collect ${name} sample`, exact: true });
    await expect(collect).toBeEnabled({ timeout: 30000 });
    await collect.press('Enter');
    await expect(page.locator('#survey-stage')).toHaveAttribute('data-samples', String(index + 1), { timeout: 15000 });
  }
  await expect(page.locator('#survey-stage')).toHaveAttribute('data-phase', 'complete');
  await page.getByRole('button', { name: 'Begin a new survey', exact: true }).press('Enter');
  await expect(page.locator('#survey-stage')).toHaveAttribute('data-samples', '0');
  expect(errors).toEqual([]);
});
test('custom settings expose keyboard zoom, switches and modal focus', async ({ page }) => {
  test.setTimeout(60000);
  await page.getByRole('button', { name: 'Open survey settings', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Close panel', exact: true })).toBeFocused();
  const slider = page.getByRole('slider', { name: 'Camera distance', exact: true });
  const before = Number(await slider.getAttribute('aria-valuenow'));
  await slider.press('ArrowRight');
  await expect(slider).not.toHaveAttribute('aria-valuenow', String(before));
  const power = page.getByRole('switch', { name: 'Toggle low power rendering', exact: true });
  await power.press('Space');
  await expect(power).toHaveAttribute('aria-checked', 'true');
  await power.press('Escape');
  await expect(page.locator('#survey-stage')).toHaveAttribute('data-phase', 'playing');
  await page.getByRole('button', { name: 'Pause survey', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Close panel', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#survey-stage')).toHaveAttribute('data-phase', 'playing');
});
test('the mobile HUD fits 320 pixels and offers a modal site selector', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const sites = page.getByRole('button', { name: 'Open survey sites', exact: true });
  await expect(sites).toBeAttached();
  await sites.press('Enter');
  await page.getByRole('tab', { name: 'Select Amber Shelf', exact: true }).press('Enter');
  await expect(page.locator('#survey-stage')).toHaveAttribute('data-selected', '1');
  await expect(page.locator('#survey-stage')).toHaveAttribute('data-phase', 'playing');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(
    true,
  );
  await page.getByRole('button', { name: 'Toggle overview camera', exact: true }).press('Enter');
  await expect(page.locator('#survey-stage')).toHaveAttribute('data-camera', 'overview');
});

test('the regional archive virtualizes real game UI with modal focus and controlled selection', async ({ page }) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 320, height: 844 });
  // ResizeObserver schedules a React update. The collection action exists in
  // both layouts: wait for the compact controls before pressing its new node.
  await expect(page.getByRole('button', { name: 'Open survey sites', exact: true })).toBeAttached();
  await expect(page.getByRole('tablist', { name: 'Survey sites', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Open field collection', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Browse regional archive', exact: true }).press('Enter');
  await expect(page.getByRole('listbox', { name: 'Regional specimen archive' })).toBeAttached();
  await expect(page.getByRole('button', { name: 'Close panel', exact: true })).toBeFocused();
  expect(await page.getByRole('option').count()).toBeLessThan(20);
  await page.getByRole('button', { name: 'Focus latest archive record', exact: true }).press('Enter');
  const last = page.getByRole('option', { name: 'Archive record KS-4000: Ironstone', exact: true });
  await expect(last).toBeFocused();
  await expect(last).toHaveAttribute('aria-setsize', '4000');
  await page.keyboard.press('Enter');
  await expect(last).toHaveAttribute('aria-selected', 'true');
  const canvas = present(await page.locator('#survey-ui').boundingBox(), 'bounding box');
  const row = present(await last.boundingBox(), 'bounding box');
  expect(row.x).toBeGreaterThanOrEqual(canvas.x);
  expect(row.x + row.width).toBeLessThanOrEqual(canvas.x + canvas.width + 1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#survey-stage')).toHaveAttribute('data-phase', 'playing');
});

for (const width of [1280, 320]) {
  for (const archive of [false, true]) {
    test(`${archive ? 'regional archive rows' : 'Collection contents'} paint above the dialog body at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1000 });
      if (width === 320) {
        await expect(page.getByRole('button', { name: 'Open survey sites', exact: true })).toBeAttached();
        await expect(page.getByRole('tablist', { name: 'Survey sites', exact: true })).toHaveCount(0);
      }
      await page.locator('#survey-stage').scrollIntoViewIfNeeded();
      await page.getByRole('button', { name: 'Open field collection', exact: true }).press('Enter');
      await expect(page.locator('#survey-stage')).toHaveAttribute('data-phase', 'samples');
      const browse = page.getByRole('button', { name: 'Browse regional archive', exact: true });
      if (archive) {
        await browse.press('Enter');
        await expect(page.locator('#survey-stage')).toHaveAttribute('data-phase', 'archive');
      }
      const target = archive
        ? page.getByRole('option', { name: 'Archive record KS-0001: Basalt', exact: true })
        : browse;
      await expect(target).toBeAttached();
      // Accessibility visibility and offscreen tile pixels both pass when the
      // main canvas covers the tile. Assert the actual browser composite.
      // Capture one viewport PNG for the artifact and both checks. On software
      // GPUs a single readback can outlast the entire assertion retry window.
      const capture = async () => {
        const box = present(await target.boundingBox(), 'bounding box');
        const png = await page.screenshot({
          scale: 'css',
          path: test.info().outputPath(archive ? 'archive-painted.png' : 'collection-painted.png'),
        });
        return screenshotColors(decodeScreenshot(png), [archive ? [59, 79, 59] : [48, 64, 55]], box);
      };
      let sample = await capture();
      let retry = false;
      await expect
        .poll(async () => {
          if (retry) sample = await capture();
          retry = true;
          return present(sample.counts[0], 'counts entry') / sample.pixels;
        })
        .toBeGreaterThan(0.35);
      expect(sample.light, 'label glyphs are visible on top of the row/button fill').toBeGreaterThan(20);
    });
  }
}
