import { expect, test, type Page, type Worker } from '@playwright/test';
import { present } from '../../src/present.ts';
import { renderedColors } from './rendered-pixels.ts';

const red = [255, 0, 0] as const;
const blue = [0, 0, 255] as const;
const spring = { type: 'spring', response: 600, dampingFraction: 1 } as const;

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/browser/compositor/');
  await page.waitForFunction(() => 'worker' in window);
});

/** CSS pixels of each color in one row of the canvas. */
const count = async (page: Page, y = 10) =>
  (await renderedColors(page, { x: 0, y, width: 200, height: 1 }, [red, blue])).counts;
/** Firefox on a machine without a graphics card may offer no WebGL 2 to workers at all. */
async function connect(page: Page) {
  const result = await page.evaluate(() => window.worker.connect());
  test.skip(result.reason === 'no-webgl2', 'This browser draws no WebGL 2 in a worker');
  expect(result).toMatchObject({ canvases: 1, reason: undefined });
  expect(result.maxTextureSize).toBeGreaterThanOrEqual(2048);
}
/** Finds the context by the calls the compositor makes on it. */
async function findContext(worker: Worker) {
  await worker.evaluate(() => {
    const { clear } = WebGL2RenderingContext.prototype;
    WebGL2RenderingContext.prototype.clear = function (mask) {
      Object.assign(self, { found: this });
      clear.call(this, mask);
    };
  });
}

test('draws pictures and images, and keeps an image that only a picture still uses', async ({ page }) => {
  await connect(page);
  await page.evaluate(async () => {
    await window.worker.image(1, '#00f');
    window.worker.commit({ x: 30, image: 1 });
    window.worker.send({ type: 'release', id: 1 });
  });
  await expect.poll(() => count(page)).toEqual([20, 0]);
  await expect.poll(() => count(page, 60)).toEqual([0, 20]);
  expect(await page.evaluate(() => window.worker.log)).toEqual(['accepted']);
});

test('motion continues while the page is blocked, and takes a new target', async ({ page }) => {
  await connect(page);
  const times = await page.evaluate(async (spring) => {
    const { worker } = window;
    worker.commit();
    // Firefox shows nothing on a canvas it was just given until the page is free once.
    while (!worker.frames.length) await new Promise((resolve) => setTimeout(resolve, 10));
    const move = (target: number, id: number) =>
      worker.commit({
        x: target,
        animations: [{ layer: 7, property: 'translateX', from: 0, target, spec: spring, id }],
      });
    move(150, 1);
    const start = worker.now();
    worker.block(250);
    move(40, 2);
    worker.block(250);
    const end = worker.now();
    // What was drawn meanwhile is reported once the page is free.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return worker.frames.filter(({ at }) => at > start && at < end).map(({ time }) => time);
  }, spring);
  // About thirty with a graphics card. Software on a busy machine draws fewer.
  expect(times.length).toBeGreaterThan(5);
  expect(times).toEqual([...new Set(times)].toSorted((a, b) => a - b));
  await expect.poll(() => page.evaluate(() => window.worker.log)).toEqual(['accepted', 'accepted', 'accepted']);
  const row = { x: 40, y: 10, width: 20, height: 1 };
  await expect.poll(async () => (await renderedColors(page, row, [red])).counts).toEqual([20]);
  // At rest it stops asking for frames.
  const rest = await page.evaluate(() => window.worker.frames.length);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.worker.frames.length)).toBe(rest);
});

test('a lost context comes back empty, and the next full picture restores it', async ({ page }) => {
  await connect(page);
  const worker = present(page.workers()[0], 'worker');
  await findContext(worker);
  await page.evaluate(() => window.worker.commit());
  await expect.poll(() => count(page)).toEqual([20, 0]);
  await worker.evaluate(async () => {
    const found: unknown = Reflect.get(self, 'found');
    if (!(found instanceof WebGL2RenderingContext)) throw new Error('No context');
    const extension = found.getExtension('WEBGL_lose_context');
    const lost = new Promise((resolve) => found.canvas.addEventListener('webglcontextlost', resolve, { once: true }));
    extension?.loseContext();
    await lost;
    setTimeout(() => extension?.restoreContext(), 50);
  });
  await expect.poll(() => page.evaluate(() => window.worker.log)).toEqual(['accepted', 'lost', 'restored']);
  await page.evaluate(() => window.worker.commit({ x: 60, color: [0, 0, 1, 1] }));
  await expect.poll(() => count(page)).toEqual([0, 20]);
});

test('reports a worker that fails, once', async ({ page }) => {
  await connect(page);
  await present(page.workers()[0], 'worker').evaluate(() => {
    setTimeout(() => {
      throw new Error('broken');
    }, 0);
    setTimeout(() => {
      throw new Error('again');
    }, 0);
  });
  await expect.poll(() => page.evaluate(() => window.worker.log)).toEqual([expect.stringContaining('broken')]);
  await expect.poll(() => page.workers().length).toBe(0);
});

test('reports a worker that can no longer draw although its context is there', async ({ page }) => {
  await connect(page);
  await present(page.workers()[0], 'worker').evaluate(() => {
    WebGL2RenderingContext.prototype.checkFramebufferStatus = () => WebGL2RenderingContext.FRAMEBUFFER_UNSUPPORTED;
  });
  await page.evaluate(() => window.worker.commit({ opacity: 0.5 }));
  await expect
    .poll(() => page.evaluate(() => window.worker.log))
    .toEqual(['accepted', expect.stringContaining('could not draw')]);
});

test('gives up on a module that never finishes loading', async ({ page }) => {
  await page.clock.install();
  await page.route('**/stalled.wasm', () => {});
  const requested = page.waitForRequest('**/stalled.wasm').then(
    () => true,
    () => false,
  );
  const result = page.evaluate(() => window.worker.connect({ module: '/stalled.wasm' }));
  const early = result.then(() => false);
  if (!(await Promise.race([requested, early]))) {
    expect((await result).reason).toBe('no-webgl2');
    return;
  }
  await page.clock.runFor(22_000);
  expect(await result).toEqual({ canvases: 0, reason: 'no-answer' });
});

test('notices a worker that stops answering, but not one that has nothing to do', async ({ page }) => {
  await page.clock.install();
  await connect(page);
  await page.evaluate(() => window.worker.commit());
  await expect.poll(() => page.evaluate(() => window.worker.log)).toEqual(['accepted']);
  // Every question is answered, so the time that passes means nothing.
  await page.clock.runFor(12_000);
  expect(await page.evaluate(() => window.worker.log)).toEqual(['accepted']);
  await present(page.workers()[0], 'worker').evaluate(() => {
    self.onmessage = null;
  });
  await page.evaluate(() => window.worker.commit());
  await page.clock.runFor(12_000);
  expect(await page.evaluate(() => window.worker.log)).toEqual([
    'accepted',
    'failed: The compositor stopped answering',
  ]);
});

test('a page that was blocked for long does not blame the worker', async ({ page }) => {
  await connect(page);
  // Shorter waits than the real ones, so that the question expires while the page is busy.
  const log = await page.evaluate(async () => {
    const { setTimeout: real } = window;
    const wait = (ms: number) => new Promise((resolve) => real(resolve, ms));
    await wait(300);
    Object.defineProperty(window, 'setTimeout', {
      value: (run: () => void, ms: number) => real(run, ms / 50),
    });
    window.worker.commit();
    window.worker.block(600);
    await wait(300);
    return window.worker.log;
  });
  expect(log).toEqual(['accepted']);
});

test('makes no canvas until the worker has shown that it can draw', async ({ page, browserName }) => {
  const connect = (options?: { software?: boolean; module?: string }) =>
    page.evaluate((options) => window.worker.connect(options), options);
  const missing = await connect({ module: '/missing.wasm' });
  expect(missing.canvases).toBe(0);
  // A browser without WebGL 2 in workers never gets as far as loading the module.
  expect(['worker-failed', 'no-webgl2']).toContain(missing.reason);
  if (browserName === 'chromium') expect(missing.reason).toBe('worker-failed');
  // Chromium's software renderer names itself. The other engines depend on the machine.
  if (browserName === 'chromium')
    expect(await connect({ software: false })).toEqual({ canvases: 0, reason: 'no-graphics-card' });
  await page.evaluate(() => {
    Object.defineProperty(window, 'Worker', {
      value: class {
        constructor() {
          throw new DOMException('denied', 'SecurityError');
        }
      },
    });
  });
  expect(await connect()).toEqual({ canvases: 0, reason: 'worker-blocked' });
  await page.evaluate(() => Object.defineProperty(window, 'Worker', { value: undefined }));
  expect(await connect()).toEqual({ canvases: 0, reason: 'no-worker' });
  expect(await page.locator('canvas').count()).toBe(0);
});
