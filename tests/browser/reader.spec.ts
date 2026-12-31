import { test, expect, type Locator, type Page } from '@playwright/test';

const site = 'http://127.0.0.1:6174';
// A cold start loads fonts and WebAssembly and compiles shaders in software. That
// took 2.4 s on an idle machine and over 5 s on a busy one, so only it waits longer.
const painted = async (page: Page) => {
  await expect(page.locator('html')).toHaveClass(/\bpainted\b/, { timeout: 20000 });
};
/** Counts bright pixels on screen inside an element whose own text is transparent. */
async function ink(page: Page, target: Locator) {
  const image = (await target.screenshot()).toString('base64');
  return page.evaluate(async (source) => {
    const picture = new Image();
    picture.src = `data:image/png;base64,${source}`;
    await picture.decode();
    const canvas = document.createElement('canvas');
    canvas.width = picture.width;
    canvas.height = picture.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is unavailable');
    context.drawImage(picture, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    return data.filter((value, index) => index % 4 === 1 && value > 180).length;
  }, image);
}

test('the page is painted on a canvas while its links, selection and focus stay native', async ({ page }) => {
  await page.goto(site + '/guide/');
  await painted(page);
  const heading = page.locator('main h1');
  await expect(heading).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  await expect.poll(() => ink(page, heading)).toBeGreaterThan(200);

  await page.locator('.learning-path a').first().click();
  await expect(page).toHaveURL(/#project-init$/);
  const code = page.locator('#project-init pre code').first();
  await expect(code).toBeInViewport();
  const source = await code.textContent();
  expect(
    await code.evaluate((node) => {
      const selection = getSelection();
      selection?.selectAllChildren(node);
      return selection?.toString();
    }),
  ).toBe(source);
  const copy = page.locator('#project-init [data-copy-code]').first();
  await copy.focus();
  await expect(copy).toBeFocused();

  await page.goto(site + '/api/#UIOptions');
  await painted(page);
  await expect(page.locator('#UIOptions h2')).toBeInViewport();
  await expect.poll(() => ink(page, page.locator('#UIOptions h2'))).toBeGreaterThan(100);
});

test('native text wraps on the painted lines', async ({ page }) => {
  await page.goto(site + '/guide/');
  await painted(page);
  await page.evaluate(() => document.fonts.ready);
  const wrong = await page.locator('main p[data-box=text]').evaluateAll((paragraphs) =>
    paragraphs.flatMap((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const height = parseFloat(getComputedStyle(paragraph).lineHeight);
      const middles = [...range.getClientRects()]
        .filter((box) => box.width > 9)
        .map((box) => box.top + box.height / 2)
        .sort((a, b) => a - b);
      const lines = middles.filter((y, index) => index === 0 || y - (middles[index - 1] ?? y) > height / 2).length;
      return lines > Math.round(paragraph.clientHeight / height) ? [paragraph.textContent] : [];
    }),
  );
  expect(wrong).toEqual([]);
});

for (const path of ['/', '/guide/', '/components/', '/play/', '/performance/'])
  test(`${path} fits the window`, async ({ page }) => {
    // Creating a WebGL context waits for the GPU process. In software, an embedded game keeps
    // that process busy enough to stop the page's own thread for seconds, and has no part here.
    await page.route('**/*embed=1', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
    await page.goto(site + path);
    await painted(page);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
  });

test('header links stay clickable after scrolling', async ({ page }) => {
  await page.goto(site + '/guide/');
  await painted(page);
  await page.evaluate(() => scrollTo({ top: 2000, behavior: 'instant' }));
  const link = page.locator('body > header').getByRole('link', { name: 'Components', exact: true });
  await expect(link).toBeInViewport();
  await link.click();
  await expect(page).toHaveURL(/\/components\/$/);
});

test('changed text and typed values are painted', async ({ page }) => {
  await page.goto(site + '/performance/');
  await painted(page);
  const heading = page.locator('main h1');
  await expect.poll(() => ink(page, heading)).toBeGreaterThan(200);
  const whole = await ink(page, heading);
  await heading.evaluate((element) => {
    element.textContent = '.';
  });
  await expect.poll(() => ink(page, heading)).toBeLessThan(whole / 10);
  const box = page.getByRole('checkbox').first();
  const before = await ink(page, box);
  await box.check();
  await expect.poll(() => ink(page, box)).toBeGreaterThan(before);
});

test('the page itself remains readable without a GPU', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await page.goto(site + '/guide/');
  await expect(page.locator('html')).toHaveClass(/\bunpainted\b/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('main h1')).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
});

test('print and forced colors use the page itself', async ({ page, browserName }) => {
  await page.goto(site + '/guide/');
  await painted(page);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('main h1')).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('#docs-surface')).toBeHidden();
  if (browserName !== 'chromium') return;
  await page.emulateMedia({ media: 'screen', forcedColors: 'active' });
  await page.reload();
  await expect(page.locator('main h1')).toBeVisible();
  await expect(page.locator('#docs-surface')).toHaveCount(0);
});

test('a painted page prints with its own layout', async ({ page, context }) => {
  const layout = (target: Page) =>
    target.evaluate(() =>
      [...document.querySelectorAll('main, main h1, main h2, main pre, footer')].slice(0, 12).map((element) => {
        const { left, top, width, height } = element.getBoundingClientRect();
        return [left, top + scrollY, width, height].map(Math.round);
      }),
    );
  const native = await context.newPage();
  await native.route('**/surface-*.js', (route) => route.abort());
  await native.goto(site + '/guide/');
  await expect(native.locator('html')).toHaveClass(/\bunpainted\b/);
  await native.emulateMedia({ media: 'print' });
  await native.evaluate(() => document.fonts.ready);
  const own = await layout(native);
  await native.close();

  await page.goto(site + '/guide/');
  await painted(page);
  const screen = await layout(page);
  await page.emulateMedia({ media: 'print' });
  await expect.poll(() => layout(page)).toEqual(own);
  await page.emulateMedia({ media: 'screen' });
  await expect.poll(() => layout(page)).toEqual(screen);
});

test('a page embedded after its first paint drops its surroundings', async ({ page }) => {
  await page.goto(site + '/play/orbital-relay/');
  await painted(page);
  await expect(page.locator('body > header')).toBeVisible();
  await page.evaluate(() => document.body.classList.add('embedded'));
  await expect(page.locator('body > header')).toBeHidden();
  await expect(page.locator('#game-stage')).toBeVisible();
});

test('the first paint waits for the canvas under the site security policy', async ({ page }) => {
  const refused: string[] = [];
  page.on('console', (message) => {
    if (/content security policy/i.test(message.text())) refused.push(message.text());
  });
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/surface-*.js', async (route) => {
    await gate;
    await route.continue();
  });
  const response = await page.goto(site + '/guide/', { waitUntil: 'commit' });
  expect(response?.headers()['content-security-policy']).toContain("script-src 'self'");
  await expect(page.locator('body')).toHaveCSS('opacity', '0');
  release();
  await painted(page);
  await expect(page.locator('body')).toHaveCSS('opacity', '1');
  expect(refused).toEqual([]);
});
