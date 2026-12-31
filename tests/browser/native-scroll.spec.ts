import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { panTouch } from './touch-pan.ts';
import { present } from '../../src/present.ts';

/** The fields this suite reads from the downloaded JSON. */
interface Diagnostics {
  source: string;
  samples: unknown[];
  estimatedRasterBytes: number;
  rasterBudgetBytes: number;
  errors: unknown;
}
const isDiagnostics = (value: unknown): value is Diagnostics =>
  typeof value === 'object' &&
  value !== null &&
  'source' in value &&
  typeof value.source === 'string' &&
  'samples' in value &&
  Array.isArray(value.samples) &&
  'estimatedRasterBytes' in value &&
  typeof value.estimatedRasterBytes === 'number' &&
  'rasterBudgetBytes' in value &&
  typeof value.rasterBudgetBytes === 'number' &&
  'errors' in value;

const snapshot = (page: Page) =>
  page.evaluate(() => {
    if (!window.nativeScrollExperiment) throw new Error('Missing nativeScrollExperiment');
    return window.nativeScrollExperiment.snapshot();
  });
const scrollTo = (page: Page, offset: number) =>
  page.evaluate((offset) => {
    if (!window.nativeScrollExperiment) throw new Error('Missing nativeScrollExperiment');
    window.nativeScrollExperiment.scrollTo(offset);
  }, offset);

test.beforeEach(async ({ page }) => {
  await page.goto('http://127.0.0.1:6174/native-scroll/');
  await expect(page.locator('#scroll-status')).toContainText('Ready.');
  // The first paint and the longer status both move the page, which would look like scrolling.
  await expect(page.locator('html.painted:not([data-stale])')).toBeAttached();
});

test('native scrolling moves actual painted tiles without another application paint', async ({ page }) => {
  const before = await page.evaluate(() => {
    const experiment = window.nativeScrollExperiment;
    if (!experiment) throw new Error('Missing nativeScrollExperiment');
    experiment.setPaused(true);
    const tile = document.querySelector<HTMLCanvasElement>('.scroll-tile');
    if (!tile) throw new Error('Missing .scroll-tile');
    const context = tile.getContext('2d');
    if (!context) throw new Error('Missing 2d context');
    const pixel = [...context.getImageData(20, 20, 1, 1).data];
    return { y: tile.getBoundingClientRect().y, paints: experiment.snapshot().tilePaints, pixel };
  });
  expect(before.pixel[3]).toBe(255);
  expect(before.pixel.slice(0, 3).some((channel) => channel > 0)).toBe(true);
  await scrollTo(page, 100);
  const after = await page.evaluate(() => {
    const tile = document.querySelector('.scroll-tile');
    if (!tile) throw new Error('Missing .scroll-tile');
    if (!window.nativeScrollExperiment) throw new Error('Missing nativeScrollExperiment');
    return { y: tile.getBoundingClientRect().y, state: window.nativeScrollExperiment.snapshot() };
  });
  expect(after.y).toBeCloseTo(before.y - 100, 1);
  expect(after.state.tilePaints).toBe(before.paints);
  expect(after.state.rawOffset).toBe(100);
  expect(after.state.errors).toEqual([]);
});

test('distant jumps paint the correct window and native item activation survives scrolling', async ({ page }) => {
  await scrollTo(page, 6000);
  await expect.poll(() => snapshot(page).then((state) => state.mountedTiles)).toContain(15);
  const state = await snapshot(page);
  expect(state.logicalOffset).toBe(6000);
  expect(state.estimatedRasterBytes).toBeLessThanOrEqual(state.rasterBudgetBytes);
  await page.locator('#native-content').getByRole('button', { name: 'Item 85', exact: true }).click();
  await expect(page.locator('#native-selection')).toHaveText('Selected item 85');
  await expect(page.locator('#canvas-selection')).toHaveText('No item selected');
  await expect(page.locator('#dom-selection')).toHaveText('No item selected');
  await expect.poll(() => snapshot(page).then((state) => state.selected)).toBe(84);
  await page.locator('#native-content').getByRole('button', { name: 'Item 86', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#native-selection')).toHaveText('Selected item 86');
});

test('resizing preserves browser ownership and teardown releases surfaces and listeners', async ({ page }) => {
  await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('#native-scroll');
    if (!viewport) throw new Error('Missing #native-scroll');
    if (!window.nativeScrollExperiment) throw new Error('Missing nativeScrollExperiment');
    window.nativeScrollExperiment.scrollTo(1700);
    viewport.style.width = '240px';
  });
  await expect.poll(() => snapshot(page).then((state) => state.viewportWidth)).toBeLessThanOrEqual(240);
  const state = await snapshot(page);
  expect(state.rawOffset).toBe(1700);
  expect(state.highWaterBytes).toBeLessThanOrEqual(state.rasterBudgetBytes);
  await page.getByRole('button', { name: 'Stop experiment', exact: true }).click();
  await expect(page.locator('.scroll-tile, .scroll-staging, [data-ludic-canvas]')).toHaveCount(0);
  const stopped = await page.evaluate(() => {
    const experiment = window.nativeScrollExperiment;
    if (!experiment) throw new Error('Missing nativeScrollExperiment');
    experiment.scrollTo(100);
    experiment.refresh();
    experiment.setPaused(false);
    experiment.destroy();
    return experiment.snapshot();
  });
  expect(stopped.destroyed).toBe(true);
  expect(stopped.mountedTiles).toEqual([]);
  expect(stopped.estimatedRasterBytes).toBe(0);
  expect(stopped.errors).toEqual([]);
});

test('diagnostics download identifies the source and retains raw copy samples', async ({ page }) => {
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download diagnostics', exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('native-scroll-prototype.json');
  const report: unknown = JSON.parse(await readFile(present(await download.path(), 'download'), 'utf8'));
  if (!isDiagnostics(report)) throw new Error('Unexpected diagnostics report');
  expect(report.source).toMatch(/^[a-f0-9]{40}(-dirty)?$/);
  expect(report.samples.length).toBeGreaterThan(0);
  expect(report.samples[0]).toHaveProperty('sceneCommitMs');
  expect(report.samples[0]).toHaveProperty('copyCallMs');
  expect(report.estimatedRasterBytes).toBeLessThanOrEqual(report.rasterBudgetBytes);
  expect(report.errors).toEqual([]);
});

test('touch panning belongs to the native scroller and does not select a row', async ({
  page,
  browserName,
  isMobile,
}) => {
  test.skip(
    browserName !== 'chromium' || !isMobile,
    'Trusted touch-drag injection is Chromium-only; physical iPhone evaluation remains pending.',
  );
  const viewport = page.locator('#native-scroll');
  await panTouch(page, viewport);
  await expect.poll(() => snapshot(page).then((state) => state.rawOffset)).toBeGreaterThan(50);
  expect(await snapshot(page).then((state) => state.selected)).toBe(-1);
  await viewport.getByRole('button', { name: 'Item 5', exact: true }).tap();
  await expect(page.locator('#native-selection')).toHaveText('Selected item 5');
});

test('persisted page transitions preserve the experiment and ordinary exit tears it down', async ({ page }) => {
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  expect(await snapshot(page).then((state) => state.destroyed)).toBe(false);
  await scrollTo(page, 6000);
  await expect.poll(() => snapshot(page).then((state) => state.mountedTiles)).toContain(15);
  await page.locator('#native-content').getByRole('button', { name: 'Item 85', exact: true }).press('Enter');
  await expect(page.locator('#native-selection')).toHaveText('Selected item 85');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })));
  expect(await snapshot(page).then((state) => state.destroyed)).toBe(true);
  await expect(page.locator('.scroll-tile, .scroll-staging, [data-ludic-canvas]')).toHaveCount(0);
});
