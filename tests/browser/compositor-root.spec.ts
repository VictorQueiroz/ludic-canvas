import { control, expect, test, type Page } from '../controls.ts';
import { present } from '../../src/present.ts';
import { decodeScreenshot } from './rendered-pixels.ts';

const view = { x: 0, y: 0, width: 360, height: 240 };
const mover = (page: Page) => control(page, 'button', { name: 'Mover' });

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/browser/compositor-root/');
  await page.waitForFunction(() => 'scene' in window);
});

/** Firefox on a machine without a graphics card may offer no WebGL 2 to workers at all. */
async function open(page: Page) {
  const info = await page.evaluate(() => window.scene.open());
  test.skip(!!info?.skipped.includes('compositor:no-webgl2'), 'This browser draws no WebGL 2 in a worker');
  expect(info).toEqual({ backend: 'compositor', features: [], skipped: [] });
}
async function shot(page: Page) {
  const { width, pixels, channels } = decodeScreenshot(await page.screenshot({ clip: view, scale: 'css' }));
  return { width, channels, pixels };
}
type Shot = Awaited<ReturnType<typeof shot>>;
/** A spring covers its last fraction of a pixel after its edges look right. */
async function still(page: Page) {
  let last = await shot(page);
  await expect
    .poll(async () => {
      const before = last;
      await page.waitForTimeout(200);
      last = await shot(page);
      return last.pixels.equals(before.pixels);
    })
    .toBe(true);
  return last;
}
function differences(a: Shot, b: Shot) {
  let different = 0;
  // The largest difference in each square of 20 pixels.
  const where: Record<string, number> = {};
  for (let i = 0; i < a.pixels.length; i++) {
    const difference = Math.abs((a.pixels[i] ?? 0) - (b.pixels[i] ?? 0));
    if (difference > 3) {
      different++;
      const p = Math.floor(i / a.channels);
      const key = `${Math.floor((p % a.width) / 20) * 20},${Math.floor(p / a.width / 20) * 20}`;
      where[key] = Math.max(where[key] ?? 0, difference);
    }
  }
  return { different, where };
}
/** The columns of row 15 that show a color. */
async function columns(page: Page, [r, g, b]: readonly [number, number, number]) {
  const { width, channels, pixels } = await shot(page);
  const found: number[] = [];
  for (let x = 0; x < width; x++) {
    const at = (15 * width + x) * channels;
    const near = (k: number, want: number) => Math.abs((pixels[at + k] ?? -99) - want) < 8;
    if (near(0, r) && near(1, g) && near(2, b)) found.push(x);
  }
  return { left: found[0], count: found.length };
}
const red = [255, 0, 0] as const;

test('shows what the page would draw', async ({ page }) => {
  await open(page);
  await expect.poll(() => columns(page, red)).toEqual({ left: 10, count: 100 });
  await page.waitForTimeout(300);
  const worker = await shot(page);
  await page.reload();
  await page.waitForFunction(() => 'scene' in window);
  await page.evaluate(() => window.scene.open({ compositor: false }));
  await expect.poll(() => columns(page, red)).toEqual({ left: 10, count: 100 });
  await page.waitForTimeout(300);
  const local = await shot(page);
  expect(differences(local, worker)).toEqual({ different: 0, where: {} });
});

for (const content of ['', ' with a text field'])
  test(`a spring${content} goes on while the page is blocked`, async ({ page }) => {
    await open(page);
    if (content) {
      await page.evaluate(() => window.scene.act('name'));
      await expect.poll(async () => (await control(page, 'textbox', { name: 'Name' }).boundingBox())?.x).toBe(10);
    }
    await expect.poll(() => columns(page, red)).toEqual({ left: 10, count: 100 });
    const worker = present(page.workers()[0], 'worker');
    await worker.evaluate(() => {
      const { clear } = WebGL2RenderingContext.prototype;
      const drawn: number[] = [];
      Object.assign(self, { drawn });
      WebGL2RenderingContext.prototype.clear = function (mask) {
        drawn.push(performance.now() + performance.timeOrigin);
        clear.call(this, mask);
      };
    });
    const [start, end] = await page.evaluate(async () => {
      window.scene.act('right');
      // Two frames: React commits, then the picture leaves with its motion.
      for (let i = 0; i < 2; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
      const start = performance.now() + performance.timeOrigin;
      window.scene.block(400);
      return [start, performance.now() + performance.timeOrigin];
    });
    const during = await worker.evaluate(
      ([start, end]) => {
        const drawn: unknown = Reflect.get(self, 'drawn');
        return Array.isArray(drawn) ? drawn.filter((at) => at > start && at < end).length : 0;
      },
      [start ?? 0, end ?? 0] as const,
    );
    // About 24 with a graphics card. Software on a busy machine draws fewer.
    expect(during).toBeGreaterThan(4);
    await expect.poll(() => columns(page, red)).toEqual({ left: 210, count: 100 });
    await expect.poll(async () => (await mover(page).boundingBox())?.x).toBe(210);
    if (content) {
      await control(page, 'textbox', { name: 'Name' }).press('End');
      await page.keyboard.type('s');
      await expect.poll(() => page.evaluate(() => window.scene.log)).toContain('Camps');
    }
  });

test('a control rests exactly where its layer does', async ({ page }) => {
  await open(page);
  // With a clock that advances at every look, motion also ends in the middle of a frame.
  await page.evaluate(() => {
    const now = performance.now.bind(performance);
    let ahead = 0;
    performance.now = () => now() + (ahead += 3);
  });
  for (let turn = 0; turn < 12; turn++) {
    const x = turn % 2 ? 50 : 210;
    await page.evaluate((way) => window.scene.act(way), x === 50 ? 'back' : 'right');
    await expect.poll(async () => (await mover(page).boundingBox())?.x).toBe(x);
  }
});

test('controls and presses follow a layer that moves', async ({ page }) => {
  await open(page);
  await expect.poll(() => columns(page, red)).toEqual({ left: 10, count: 100 });
  await page.evaluate(() => window.scene.act('slow'));
  await page.evaluate(() => window.scene.act('right'));
  const at = async () => present((await mover(page).boundingBox()) ?? undefined, 'box').x;
  await expect.poll(at).toBeGreaterThan(20);
  // 50 pixels a second. A screenshot takes time, so the control is read before and after it.
  const before = await at();
  const { left } = await columns(page, red);
  const after = await at();
  expect(after).toBeLessThan(200);
  expect(left).toBeGreaterThanOrEqual(Math.floor(before) - 2);
  expect(left).toBeLessThanOrEqual(Math.ceil(after) + 2);
  // Where it was, where it will be, and where it is.
  await page.mouse.click(12, 30);
  await page.mouse.click(300, 30);
  expect(await page.evaluate(() => window.scene.log)).toEqual([]);
  await page.mouse.click((await at()) + 50, 30);
  expect(await page.evaluate(() => window.scene.log)).toEqual(['press']);
});

test('a new target and a new color take over without a jump', async ({ page }) => {
  await open(page);
  await expect.poll(() => columns(page, red)).toEqual({ left: 10, count: 100 });
  const path = await page.evaluate(async () => {
    const canvas = document.querySelector('canvas');
    const at = () => {
      const painted: { label: string; x: number }[] = [];
      canvas?.dispatchEvent(new CustomEvent('ludic-controls', { detail: painted }));
      return painted.find(({ label }) => label === 'Mover')?.x ?? NaN;
    };
    const origin = canvas?.getBoundingClientRect().x ?? NaN;
    const path: { x: number; time: number }[] = [];
    const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
    const watch = async (ms: number) => {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        await frame();
        path.push({ x: origin + at(), time: performance.now() });
      }
    };
    window.scene.act('right');
    await watch(150);
    window.scene.act('back', 'heat');
    await watch(1500);
    return path;
  });
  const peak = Math.max(...path.map(({ x }) => x));
  expect(peak).toBeGreaterThan(50);
  expect(peak).toBeLessThan(210);
  expect(path.at(-1)?.x).toBe(50);
  for (const [i, { x, time }] of path.entries()) {
    const last = path[i - 1];
    // The spring never goes faster than about 1.5 pixels a millisecond.
    if (last) expect(Math.abs(x - last.x)).toBeLessThan((time - last.time + 20) * 1.5);
  }
  await expect.poll(() => columns(page, [0, 255, 255])).toEqual({ left: 50, count: 100 });
});

test('sends nothing while nothing changes, and a live image when it does', async ({ page }) => {
  await open(page);
  await expect.poll(() => columns(page, red)).toEqual({ left: 10, count: 100 });
  await page.waitForTimeout(200);
  const sent = (wait: number) =>
    page.evaluate(async (wait) => {
      const from = window.scene.messages.length;
      await new Promise((resolve) => setTimeout(resolve, wait));
      return window.scene.messages.slice(from);
    }, wait);
  expect(await sent(200)).toEqual([]);
  const from = await page.evaluate(() => {
    const { length } = window.scene.messages;
    window.scene.act('live');
    return length;
  });
  await expect
    .poll(() => page.evaluate((from) => window.scene.messages.slice(from).filter((type) => type !== 'ping'), from))
    .toEqual(['bitmap', 'commit', 'release']);
});

test('comes back after a lost context', async ({ page }) => {
  await open(page);
  const worker = present(page.workers()[0], 'worker');
  await worker.evaluate(() => {
    const { clear } = WebGL2RenderingContext.prototype;
    WebGL2RenderingContext.prototype.clear = function (mask) {
      Object.assign(self, { found: this });
      clear.call(this, mask);
    };
  });
  await page.evaluate(() => window.scene.act('right'));
  await expect.poll(() => columns(page, red)).toEqual({ left: 210, count: 100 });
  const before = await still(page);
  await worker.evaluate(async () => {
    const found: unknown = Reflect.get(self, 'found');
    if (!(found instanceof WebGL2RenderingContext)) throw new Error('No context');
    const extension = found.getExtension('WEBGL_lose_context');
    const lost = new Promise((resolve) => found.canvas.addEventListener('webglcontextlost', resolve, { once: true }));
    extension?.loseContext();
    await lost;
    setTimeout(() => extension?.restoreContext(), 50);
  });
  await expect.poll(() => page.evaluate(() => window.scene.log)).toEqual(['lost', 'restored']);
  await expect.poll(async () => differences(before, await shot(page))).toEqual({ different: 0, where: {} });
});

const die = (page: Page) =>
  present(page.workers()[0], 'worker').evaluate(() => {
    setTimeout(() => {
      throw new Error('Out of order');
    }, 0);
  });
const canvases = (page: Page) => page.locator('canvas');

test('a worker that fails is replaced, and the page takes over after the second', async ({ page }) => {
  await open(page);
  await expect.poll(() => columns(page, red)).toEqual({ left: 10, count: 100 });
  // The pictures it loads can appear a frame after the rest.
  const before = await still(page);
  await die(page);
  await expect.poll(() => page.evaluate(() => window.scene.log)).toEqual(['lost', expect.any(String), 'restored']);
  expect((await page.evaluate(() => window.scene.log))[1]).toContain('Out of order');
  await expect.poll(async () => differences(before, await shot(page))).toEqual({ different: 0, where: {} });
  await expect(canvases(page)).toHaveCount(2);
  expect(page.workers()).toHaveLength(1);
  expect((await page.evaluate(() => window.scene.info()))?.backend).toBe('compositor');

  // The second failure comes while a layer moves.
  await page.evaluate(() => window.scene.act('slow'));
  await page.evaluate(() => window.scene.act('right'));
  const at = async () => present((await mover(page).boundingBox()) ?? undefined, 'box').x;
  await expect.poll(at).toBeGreaterThan(20);
  const left = await at();
  await die(page);
  await expect.poll(() => page.evaluate(() => window.scene.log.length)).toBe(6);
  const info = await page.evaluate(() => window.scene.info());
  expect(info?.backend).toMatch(/^web/);
  expect(info?.skipped).toContain('compositor:worker-failed');
  const resumed = await at();
  expect(resumed).toBeGreaterThanOrEqual(left);
  expect(resumed).toBeLessThan(200);
  await expect.poll(async () => (await columns(page, red)).count).toBe(100);
  await expect(canvases(page)).toHaveCount(1);
  expect(page.workers()).toHaveLength(0);
  await page.mouse.click((await at()) + 50, 30);
  expect((await page.evaluate(() => window.scene.log)).at(-1)).toBe('press');
  await page.evaluate(() => window.scene.act('live'));
  await expect.poll(() => columns(page, red), { timeout: 10_000 }).toEqual({ left: 210, count: 100 });
});

test.describe('under a strict content security policy', () => {
  /** Scripts and workers from their own origin only, never from a blob. */
  async function restrict(page: Page, workers = "'self'") {
    const policy = [
      "default-src 'none'",
      "script-src 'self' 'wasm-unsafe-eval'",
      `worker-src ${workers}`,
      // The pictures of this page are data. The package itself needs its own origin only.
      "connect-src 'self' data:",
      "img-src 'self' data: blob:",
      "style-src 'unsafe-inline'",
    ].join('; ');
    await page.route('http://**', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy } });
    });
    const broken: string[] = [];
    page.on('console', (message) => {
      if (/content security policy/i.test(message.text())) broken.push(message.text());
    });
    await page.reload();
    await page.waitForFunction(() => 'scene' in window);
    return broken;
  }
  test('the compositor runs', async ({ page }) => {
    const broken = await restrict(page);
    await open(page);
    await expect.poll(() => columns(page, red)).toEqual({ left: 10, count: 100 });
    expect(broken).toEqual([]);
  });
  test('the page draws where workers are forbidden', async ({ page }) => {
    await restrict(page, "'none'");
    const info = await page.evaluate(() => window.scene.open());
    expect(info?.skipped).toContain('compositor:worker-blocked');
    await expect.poll(() => columns(page, red)).toEqual({ left: 10, count: 100 });
  });
});

/** How far the worker's canvas is from the content area it covers. */
// Borders and padding are only used without a transform, so plain boxes are enough.
const distance = (page: Page) =>
  page.evaluate(() => {
    const [anchor, worker] = [...document.querySelectorAll('canvas')].map((canvas) => {
      const css = getComputedStyle(canvas);
      const inset = (side: string) =>
        parseFloat(css.getPropertyValue(`border-${side}-width`)) + parseFloat(css.getPropertyValue(`padding-${side}`));
      const { left, top, right, bottom } = canvas.getBoundingClientRect();
      return [left + inset('left'), top + inset('top'), right - inset('right'), bottom - inset('bottom')];
    });
    return Math.max(...(anchor ?? []).map((at, i) => Math.abs(at - (worker?.[i] ?? NaN))));
  });

for (const style of [
  'transform: translate(40px, 20px)',
  'translate: -50% -50%; margin: 130px 0 0 200px',
  'transform: rotate(10deg) scale(0.8); transform-origin: 20px 30px',
  'margin: 7.4px 0 0 13.6px',
  'border: 6px solid white; padding: 4px 9px',
  'box-sizing: border-box; border: 5px solid white; border-left-width: 15px',
])
  test(`covers a canvas with ${style}`, async ({ page }) => {
    await open(page);
    await page.evaluate((style) => {
      const canvas = document.querySelector('canvas');
      if (canvas) canvas.style.cssText += style;
    }, style);
    await expect.poll(() => distance(page)).toBeLessThan(0.1);
  });

for (const [what, style] of [
  ['a transform', 'transform: translate(40px, 20px)'],
  ['a position', 'position: absolute; left: 30px; top: 50px'],
  ['a transition', 'transition: translate 300ms; translate: 60px 30px'],
  // The same size with the content area elsewhere.
  ['uneven padding', 'padding-left: 0; padding-right: 12px'],
])
  test(`follows a canvas at rest through ${what}`, async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      if (canvas) canvas.style.paddingLeft = '12px';
    });
    await still(page);
    await page.evaluate((style) => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return;
      canvas.getBoundingClientRect();
      canvas.style.cssText += style;
    }, style);
    await page.waitForTimeout(400);
    await expect.poll(() => distance(page)).toBeLessThan(0.1);
  });

test('leaves the page as it was', async ({ page }) => {
  await open(page);
  await expect(page.locator('canvas')).toHaveCount(2);
  await page.evaluate(() => window.scene.destroy());
  await expect(page.locator('canvas')).toHaveCount(1);
  expect(await page.locator('div').first().getAttribute('style')).toBeFalsy();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('draws on the page where the compositor cannot run, and says why', async ({ page, browserName }) => {
  await page.evaluate(() => Object.defineProperty(window, 'OffscreenCanvas', { value: undefined }));
  const info = await page.evaluate(() => window.scene.open());
  expect(info?.backend).toBe('webgl1');
  expect(info?.skipped).toEqual(['compositor:no-offscreen-canvas']);
  await expect.poll(() => columns(page, red)).toEqual({ left: 10, count: 100 });
  await expect(page.locator('canvas')).toHaveCount(1);
  if (browserName !== 'chromium') return;
  await page.reload();
  await page.waitForFunction(() => 'scene' in window);
  const careful = await page.evaluate(() => window.scene.open({ compositor: true }));
  expect(careful?.skipped).toEqual(['compositor:no-graphics-card']);
});

test('refuses a supplied context and native scrolling', async ({ page }) => {
  expect(await page.evaluate(() => window.scene.refuse('context'))).toContain('cannot use a supplied WebGL context');
  expect(await page.evaluate(() => window.scene.refuse('native'))).toContain('requires canvas scroll presentation');
});
