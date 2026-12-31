import { test, expect } from '@playwright/test';
import { present } from '../../src/present.ts';

for (const mode of ['ui', 'external']) {
  test(`map example routes ${mode} wheel input and blocks sidebar zoom`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === 'mobile-webkit', 'Mobile WebKit does not support mouse wheel injection.');
    await page.goto('http://127.0.0.1:6174/input/');
    const stage = page.locator(`#map-${mode}`);
    await expect(stage.getByRole('button', { name: 'Reset map zoom' })).toBeEnabled();
    await expect(page.locator('#map-external').getByRole('button', { name: 'Reset map zoom' })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath(`map-${mode}.png`), fullPage: true });
    await stage.scrollIntoViewIfNeeded();
    const rect = present(await stage.boundingBox(), 'bounding box');
    const status = page.locator(`#zoom-${mode}`);
    await page.mouse.move(rect.x + 50, rect.y + 100);
    await page.mouse.wheel(0, 100);
    await expect(status).not.toHaveText('Map zoom: 1.00×');
    const zoom = await status.textContent();
    const list = stage.getByRole('region', { name: 'Map waypoints' });
    await expect(list).toBeAttached();
    await page.mouse.move(rect.x + rect.width - 50, rect.y + 75);
    // Native browsers can limit a single large wheel event to a viewport-sized step.
    // Keep scrolling until the last row reaches the viewport before testing its boundary.
    await expect
      .poll(async () => {
        await page.mouse.wheel(0, 10000);
        const row = present(
          await stage.getByRole('button', { name: 'Waypoint 12', exact: true }).boundingBox(),
          'boundingBox',
        );
        const reset = present(
          await stage.getByRole('button', { name: 'Reset map zoom' }).boundingBox(),
          'bounding box',
        );
        return row.y + row.height <= reset.y;
      })
      .toBe(true);
    await page.mouse.wheel(0, 100);
    await expect(status).toHaveText(present(zoom, 'zoom'));
    await stage.getByRole('button', { name: 'Reset map zoom' }).press('Enter');
    await expect(status).toHaveText('Map zoom: 1.00×');
  });
}
