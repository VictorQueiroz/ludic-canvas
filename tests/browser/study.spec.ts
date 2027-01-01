import { expect, test } from '@playwright/test';
import { studyControls } from '../support/study.ts';

test('motion study has identical keyboard poses in worker, recovered and local playback', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Check worker delivery with the built Chromium site');
  // Plays the whole keyboard journey three times. With software graphics that took 23 to 29 seconds in CI.
  test.setTimeout(60_000);
  const poses = new Map<string, string>();
  for (const local of [false, true]) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    if (local) await page.addInitScript(() => Object.defineProperty(window, 'Worker', { value: undefined }));
    const [worker] = await Promise.all([
      local
        ? undefined
        : page.waitForEvent('worker', { predicate: (w) => w.url().includes('motion-worker'), timeout: 10000 }),
      page.goto('http://127.0.0.1:6174/'),
    ]);
    await expect(page.locator('html')).toHaveClass(/\bpainted\b/);
    await studyControls(page, poses, worker);
  }
});

test('failed local setup leaves a readable landing page without motion controls', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Worker', { value: undefined });
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await page.goto('http://127.0.0.1:6174/');
  await expect(page.locator('#demo-status')).toContainText('could not start');
  await expect(page.locator('html')).toHaveClass(/\bunpainted\b/);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toBeVisible();
  await expect(heading).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('.motion-study')).toBeHidden();
  await expect(page.locator('.motion-study').getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Start building/ })).toHaveAttribute('href', '/guide/');
});

test('runtime guide exposes keyboard-copyable opt-in code and rollback', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Clipboard permissions for installed Chromium');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('http://127.0.0.1:6174/guide/#runtime-choice');
  const section = page.locator('#runtime-choice');
  await expect(section).toContainText('Returning to an earlier version');
  for (const [title, code] of [
    ['Recovering a canvas', 'recoverCanvas(previous)'],
    ['Opting in to the engine', 'prepareEngine('],
    ['Opting in to shaping', 'createShaper('],
  ] as const) {
    const copy = section.getByRole('button', { name: `Copy ${title} code` });
    await copy.focus();
    await copy.press('Enter');
    await expect(copy).toHaveText('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(code);
  }
  await section.locator('a[href="#motion-study"]').click();
  await expect(page).toHaveURL(/#motion-study$/);
});
