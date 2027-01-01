import { motionReport } from './graphics-report.ts';
import { decodeScreenshot } from './rendered-pixels.ts';
import { expect, test, type Page } from '@playwright/test';
import { present } from '../../src/present.ts';

async function reportMotion(page: Page, worker: boolean) {
  const threaded = await page.evaluate(() => window.player.threaded);
  await motionReport(page, worker, threaded);
  return threaded;
}

declare global {
  interface Window {
    enableWorker(): void;
  }
}

function pixel(page: Page, x: number) {
  return page.evaluate((x) => {
    const src = document.querySelector('canvas');
    if (!src) throw new Error('Missing canvas');
    const out = document.createElement('canvas').getContext('2d');
    if (!out) throw new Error('Missing 2d context');
    out.drawImage(src, 0, 0, 120, 60);
    return [...out.getImageData(x, 30, 1, 1).data];
  }, x);
}

/** Firefox can hang when a page copies a canvas that a worker is animating (#328).
 * During playback, read the pixels from a screenshot instead. */
async function shown(page: Page, x: number) {
  const { width, height, channels, pixels } = decodeScreenshot(await page.locator('canvas').screenshot());
  const at = (Math.floor(height / 2) * width + Math.round((x * width) / 120)) * channels;
  return [...pixels.subarray(at, at + 3)];
}

for (const threaded of [false, true]) {
  test(`motion compositor seeks, resizes and plays (${threaded ? 'worker' : 'local'})`, async ({ page }) => {
    if (!threaded) await page.addInitScript(() => Object.defineProperty(window, 'Worker', { value: undefined }));
    await page.addInitScript(() => {
      if (typeof Worker !== 'function') return;
      const send = Worker.prototype.postMessage;
      const Base = Worker;
      window.Worker = class extends Base {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          performance.mark('worker-created');
          this.addEventListener('message', () => performance.mark('ready'), { once: true });
        }
      };
      Base.prototype.postMessage = function (message: unknown, options) {
        send.call(this, message, options as StructuredSerializeOptions);
        if (typeof message === 'object' && message && 'type' in message && message.type === 'start')
          performance.mark('surface-posted');
      };
    });
    await page.goto('/tests/browser/motion/');
    await page.waitForFunction(() => window.player !== undefined, undefined, { timeout: 5000 });
    await expect.poll(() => pixel(page, 60)).toEqual([128, 0, 128, 255]);
    const supported = await page.evaluate(() =>
      Boolean(
        window.Worker &&
        typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function' &&
        window.OffscreenCanvas &&
        new OffscreenCanvas(1, 1).getContext('2d'),
      ),
    );
    expect(await reportMotion(page, threaded)).toBe(supported);
    if (supported)
      console.log(
        'worker timings',
        await page.evaluate(() => ({
          startup: performance.measure('startup', 'worker-created', 'ready').duration,
          post: performance.measure('post', 'ready', 'surface-posted').duration,
        })),
      );
    await page.evaluate(() => {
      window.player.resize(240, 120, 2);
      window.player.seek(0);
    });
    await expect.poll(() => pixel(page, 20)).toEqual([255, 0, 0, 255]);
    await expect.poll(() => page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.width)).toBe(480);
    await page.evaluate(() => window.player.play());
    await expect.poll(() => shown(page, 100)).toEqual([0, 0, 255]);
    expect(await shown(page, 20)).toEqual([255, 255, 255]);
    await page.evaluate(() => {
      window.player.destroy();
      window.player.destroy();
      window.player.play();
    });
  });
}

for (const owned of [true, false]) {
  test('recover after canvas transfer: ' + (owned ? 'library' : 'application'), async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Exercise Chromium transfer failure');
    await page.addInitScript(() => {
      const original = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message: unknown, transfer) {
        if (typeof message === 'object' && message && 'type' in message && message.type === 'start') {
          document.body.dataset.handoff = 'failed';
          const canvas = document.querySelector('canvas');
          if (!canvas) throw new Error('Missing canvas');
          canvas.className = 'player';
          canvas.style.width = '100px';
          canvas.style.height = '50px';
          throw new Error('Injected handoff failure');
        }
        return original.call(this, message, transfer as StructuredSerializeOptions);
      };
    });
    await page.goto('/tests/browser/motion/' + (owned ? '?owned' : ''));
    await expect(page.locator('body')).toHaveAttribute('data-handoff', 'failed');
    await expect(page.locator('canvas')).toHaveClass('player');
    await expect(page.locator('canvas')).toHaveCSS('width', '100px');
    await expect(page.locator('canvas')).toHaveCSS('height', '50px');
    await expect.poll(() => pixel(page, 60)).toEqual([128, 0, 128, 255]);
    expect(await reportMotion(page, true)).toBe(false);
    await expect(page.locator('canvas')).toHaveCount(1);
    await page.evaluate(() => window.player.destroy());
    await expect(page.locator('canvas')).toHaveCount(owned ? 0 : 1);
  });
}

test('isolated worker reaches the requested pose without shared memory', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Exercise Chromium isolation');
  await page.route(
    (url) => url.pathname === '/tests/browser/motion/' || url.pathname.includes('/motion-worker.'),
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          'cross-origin-opener-policy': 'same-origin',
          'cross-origin-embedder-policy': 'require-corp',
        },
      });
    },
  );
  await page.goto('/tests/browser/motion/');
  await expect.poll(() => pixel(page, 60)).toEqual([128, 0, 128, 255]);
  await reportMotion(page, true);
  expect(await page.evaluate(() => [crossOriginIsolated, window.player.threaded])).toEqual([true, true]);
  await page.evaluate(() => window.player.destroy());
});

for (const owned of [true, false]) {
  test(
    'lost worker restores one focused surface ' + (owned ? 'library' : 'application'),
    async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', 'Exercise Chromium transfer failure');
      await page.addInitScript(() => {
        const Base = Worker;
        window.Worker = class extends Base {
          constructor(url: string | URL, options?: WorkerOptions) {
            super(url, options);
            window.addEventListener('fail-motion', () => {
              this.terminate();
              this.dispatchEvent(new ErrorEvent('error', { message: 'lost', cancelable: true }));
            });
          }
        };
      });
      await page.goto('/tests/browser/motion/' + (owned ? '?owned' : ''));
      await page.waitForFunction(() => window.player?.threaded);
      const state = await page.evaluate(() => {
        const canvas = document.querySelector('canvas');
        if (!canvas) throw new Error('Missing canvas');
        canvas.tabIndex = 0;
        document.body.style.height = '3000px';
        canvas.focus();
        window.scrollTo(0, 60);
        window.player.play();
        for (const hidden of [true, true, false, false]) {
          Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
          document.dispatchEvent(new Event('visibilitychange'));
        }
        window.player.resize(120, 60, 2);
        window.player.resize(240, 120, 1);
        window.player.pause();
        window.player.seek(200);
        window.dispatchEvent(new Event('fail-motion'));
        const replacement = document.querySelector('canvas');
        if (!replacement) throw new Error('Missing canvas');
        window.dispatchEvent(new Event('fail-motion'));
        return [
          replacement !== canvas,
          document.activeElement === replacement,
          scrollY,
          replacement.width,
          replacement === document.querySelector('canvas'),
        ];
      });
      expect(await reportMotion(page, true)).toBe(false);
      expect(state).toEqual([true, true, 60, 240, true]);
      await expect.poll(() => pixel(page, 60)).toEqual([128, 0, 128, 255]);
      await page.evaluate(() => window.player.destroy());
    },
  );
}

test('owned surfaces replay identical local and worker poses across lifetimes', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Require real OffscreenCanvas worker presentation');
  await page.addInitScript(() => {
    const WorkerClass = window.Worker;
    Object.defineProperty(window, 'Worker', { configurable: true, value: undefined });
    Object.assign(window, { enableWorker: () => Object.defineProperty(window, 'Worker', { value: WorkerClass }) });
  });
  await page.goto('/tests/browser/motion/?owned');
  await page.waitForFunction(() => window.player !== undefined);
  const reference = new Map<number, ReturnType<typeof decodeScreenshot>>();
  const canvas = page.locator('canvas');
  for (let cycle = 0; cycle < 4; cycle++) {
    if (cycle)
      await page.evaluate(() => {
        if (!window.Worker) window.enableWorker();
        window.mountOwned();
      });
    await expect(canvas).toHaveCount(1);
    for (const [time, x, color] of [
      [400, 100, [0, 0, 255, 255]],
      [0, 20, [255, 0, 0, 255]],
      [200, 60, [128, 0, 128, 255]],
    ] as const) {
      await page.evaluate((t) => window.player.seek(t), time);
      await expect.poll(() => pixel(page, x)).toEqual(color);
      if (time === 400) await reportMotion(page, cycle > 0);
      expect(await page.evaluate(() => window.player.threaded)).toBe(cycle > 0);
      const screenshot = await canvas.screenshot();
      await test.info().attach(`cycle-${cycle}-pose-${time}`, { body: screenshot, contentType: 'image/png' });
      const actual = decodeScreenshot(screenshot);
      if (!cycle) reference.set(time, actual);
      else {
        const expected = present(reference.get(time), 'reference pose');
        expect([actual.width, actual.height, actual.channels]).toEqual([
          expected.width,
          expected.height,
          expected.channels,
        ]);
        expect(actual.pixels.equals(expected.pixels), `cycle ${cycle}, pose ${time} ms`).toBe(true);
      }
    }
    await page.evaluate(() => window.player.destroy());
    await expect(canvas).toHaveCount(0);
    await expect.poll(() => page.workers().length).toBe(0);
  }
});
