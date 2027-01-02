import { present } from '../../src/present.ts';
import { graphicsReport, observeAdapter } from './graphics-report.ts';
import { control, test, expect, type Page } from '../controls.ts';
import { renderedColors } from './rendered-pixels.ts';
import { webgpuArgs } from './graphics-args.ts';

test.skip(({ browserName }) => browserName !== 'chromium', 'Requires Chromium software WebGPU');
test.use({
  launchOptions: {
    args: webgpuArgs,
  },
});
test('WebGPU paints batched primitives, clips, updates live images and releases the surface', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses the Chromium software adapter');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await observeAdapter(page);
  await page.goto('/tests/browser/webgpu/');
  await expect(page.locator('output')).toHaveText('WebGPU');
  await graphicsReport(page, 'webgpu', present(await page.evaluate(() => window.gpuDemo.info), 'renderer'));
  const frame = () => page.evaluate(() => window.gpuDemo.frame());
  await expect.poll(async () => (await frame()).drawCalls).toBeGreaterThan(1);
  await checkScene(page);
  await page.evaluate(() => window.gpuDemo.showScroll());
  await expect
    .poll(async () => {
      await frame();
      return page.evaluate(() => window.gpuDemo.diagnostics());
    })
    .toMatchObject([
      { label: 'Canvas rows', presentation: 'canvas', tiles: 0, canvasReason: expect.stringContaining('WebGL') },
    ]);
  await page.evaluate(() => window.gpuDemo.lose());
  await expect.poll(() => page.evaluate(() => window.gpuDemo.losses())).toBe(1);
  expect(await frame()).toMatchObject({ contextLost: true, drawCalls: 0, textureBytes: 0 });
  expect(await page.evaluate(() => window.gpuDemo.recreate())).toBe(true);
  expect((await renderedColors(page, { x: 0, y: 0, width: 360, height: 100 }, [[204, 136, 68]])).counts[0]).toBe(36000);
  expect(await page.evaluate(() => window.gpuDemo.errors)).toEqual([]);
  expect(errors).toEqual([]);
});

test('a start that fails after WebGPU is ready gives the device back', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses the Chromium software adapter');
  await page.goto('/tests/browser/');
  await expect(control(page, 'button', { name: 'Below', exact: true })).toBeVisible();
  const result = await page.evaluate(async () => {
    const { destroy } = GPUDevice.prototype;
    let destroyed = 0;
    GPUDevice.prototype.destroy = function () {
      destroyed++;
      return destroy.call(this);
    };
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const error = await window.contract
      .createUI({ canvas, renderer: 'webgpu', layout: '/missing-layout.wasm' })
      .then(() => undefined, String);
    const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
    return { error, destroyed, configured: !!context?.getConfiguration() };
  });
  expect(result).toEqual({ error: expect.any(String), destroyed: 1, configured: false });
});

test('automatic selection upgrades dedicated canvas scrolling and falls back before claiming the surface', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses the Chromium software adapter');
  await page.goto('/tests/browser/');
  await expect(control(page, 'button', { name: 'Below', exact: true })).toBeVisible();
  const results = await page.evaluate(async () => {
    const { createUI } = window.contract;
    async function render(context?: WebGLRenderingContext) {
      const canvas = (context?.canvas as HTMLCanvasElement | undefined) ?? document.createElement('canvas');
      document.body.append(canvas);
      const ui = await createUI({ canvas, context, renderer: 'auto', scrollMode: 'canvas', autoStart: false });
      try {
        const actual = canvas.getContext('webgpu') ? 'webgpu' : canvas.getContext('webgl2') ? 'webgl2' : 'webgl1';
        if (actual !== ui.rendererInfo?.backend) throw new Error('Renderer mismatch');
        return ui.rendererInfo;
      } finally {
        ui.destroy();
        canvas.remove();
      }
    }
    const first = await render();
    const shared = document.createElement('canvas').getContext('webgl');
    if (!shared) throw new Error('Missing webgl context');
    const second = await render(shared);
    let attempts = 0;
    Object.defineProperty(navigator, 'gpu', {
      value: {
        async requestAdapter() {
          attempts++;
          throw new DOMException('denied', 'NotAllowedError');
        },
      },
    });
    const fallback = await render();
    return { first, second, fallback, attempts };
  });
  expect(results).toMatchObject({
    first: { backend: 'webgpu', skipped: [] },
    second: { backend: 'webgl1', skipped: ['webgpu:supplied-context', 'webgl2:supplied-context'] },
    fallback: { backend: 'webgl2', features: ['vertex-arrays', 'instancing'], skipped: ['webgpu:NotAllowedError'] },
    attempts: 1,
  });
});

test('cancelling automatic adapter selection never claims the canvas', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses a secure test origin');
  await page.goto('/tests/browser/');
  await expect(control(page, 'button', { name: 'Below', exact: true })).toBeVisible();
  const result = await page.evaluate(async () => {
    const { createUI } = window.contract;
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const abort = new AbortController();
    let attempts = 0;
    const original = canvas.getContext.bind(canvas);
    canvas.getContext = new Proxy(original, {
      apply(target, self, args): unknown {
        attempts++;
        return Reflect.apply(target, self, args);
      },
    });
    Object.defineProperty(navigator, 'gpu', {
      value: {
        async requestAdapter() {
          abort.abort();
          return null;
        },
      },
    });
    const name = await createUI({ canvas, renderer: 'auto', scrollMode: 'canvas', signal: abort.signal }).then(
      () => '',
      (error: Error) => error.name,
    );
    const count = attempts;
    const retry = await createUI({ canvas, renderer: 'webgl1', autoStart: false });
    retry.destroy();
    canvas.remove();
    return { name, count };
  });
  expect(result).toEqual({ name: 'AbortError', count: 0 });
});
test('automatic selection propagates operational device failure without claiming the canvas', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium', 'Desktop renderer selection');
  await page.goto('/tests/browser/');
  await expect(control(page, 'button', { name: 'Below', exact: true })).toBeVisible();
  const result = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const failure = new Error('device allocation failed');
    Object.defineProperty(navigator, 'gpu', {
      value: {
        requestAdapter: async () => ({
          features: new Set(),
          requestDevice: async () => {
            throw failure;
          },
        }),
      },
    });
    const { createUI } = window.contract;
    const error = await createUI({ canvas, renderer: 'auto', scrollMode: 'canvas', autoStart: false }).then(
      (root) => {
        root.destroy();
        return false;
      },
      (e: unknown) => e === failure,
    );
    const available = !!canvas.getContext('webgl');
    canvas.remove();
    return { error, available };
  });
  expect(result).toEqual({ error: true, available: true });
});

async function checkScene(page: Page) {
  const frame = () => page.evaluate(() => window.gpuDemo.frame());
  const colors = await renderedColors(page, { x: 0, y: 0, width: 360, height: 100 }, [
    [255, 0, 0],
    [0, 0, 255],
    [0, 255, 0],
    [255, 0, 255],
    [255, 255, 255],
    [255, 255, 0],
  ]);
  expect(colors.counts[0]).toBeGreaterThan(6000);
  expect(colors.counts[1]).toBeGreaterThan(1800);
  expect(colors.counts[1]).toBeLessThanOrEqual(2000);
  expect(colors.counts[2]).toBe(10000);
  expect(colors.counts[3]).toBeGreaterThan(400);
  expect(colors.counts[4]).toBeGreaterThan(50);
  expect(colors.counts[5]).toBeGreaterThan(300);
  await page.evaluate(() => window.gpuDemo.update());
  expect((await frame()).textureBytes).toBe(16 * 8 * 4);
  expect((await renderedColors(page, { x: 100, y: 0, width: 100, height: 100 }, [[0, 255, 255]])).counts[0]).toBe(
    10000,
  );
  await page.evaluate(() => window.gpuDemo.invalidate());
  expect((await frame()).textureBytes).toBe(16 * 8 * 4);
  expect((await renderedColors(page, { x: 100, y: 0, width: 100, height: 100 }, [[0, 0, 255]])).counts[0]).toBe(10000);
}

for (const renderer of ['webgl1', 'webgl2', 'webgpu'] as const) {
  test(renderer + ' repeats interactive roots through loss without retaining resources', async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'Desktop software adapters');
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await observeAdapter(page);
    await page.goto('/tests/browser/webgpu/?renderer=' + renderer);
    await expect(page.locator('output')).toHaveText(renderer);
    const frame = () => page.evaluate(() => window.gpuDemo.frame());
    for (let cycle = 1; cycle <= 2; cycle++) {
      if (cycle > 1) await page.evaluate(() => window.gpuDemo.remount());
      const actual = present(await page.evaluate(() => window.gpuDemo.info), 'renderer');
      await graphicsReport(page, renderer, actual);
      expect(actual.backend).toBe(renderer);
      await expect.poll(async () => (await frame()).drawCalls).toBeGreaterThan(1);
      await checkScene(page);
      await page.evaluate(() => window.gpuDemo.interact());
      const editor = control(page, 'textbox', { name: 'Note' });
      // The previous tree also has a resident image. Wait for this tree's scroll region.
      const offset = () => page.evaluate(() => window.gpuDemo.offset());
      await expect.poll(offset).toBe(0);
      // The image. An empty field has no picture.
      expect((await frame()).textureBytes).toBe(16 * 8 * 4);
      await expect(page.locator('canvas')).toHaveCount(1);
      await expect(page.locator('[data-ludic-canvas="accessibility"]')).toHaveCount(1);
      await expect(control(page, 'button', { name: 'Action' })).toBeAttached();
      await editor.fill('hello');
      await expect(editor).toHaveValue('hello');
      const field = await editor.boundingBox();
      await expect.poll(async () => (await frame()).textureBytes).toBe((16 * 8 + field.width * field.height) * 4);
      await page.mouse.move(320, 50);
      await page.mouse.wheel(0, 120);
      await expect.poll(offset).toBe(100);
      expect((await renderedColors(page, { x: 300, y: 10, width: 40, height: 80 }, [[0, 255, 0]])).counts[0]).toBe(
        3200,
      );
      await page.evaluate(() => window.gpuDemo.lose());
      await expect.poll(() => page.evaluate(() => window.gpuDemo.losses())).toBe(cycle);
      expect(await frame()).toMatchObject({ contextLost: true, drawCalls: 0, textureBytes: 0 });
      await page.evaluate(() => window.gpuDemo.destroy());
      await expect(page.locator('canvas,input,textarea,button,[data-ludic-canvas]')).toHaveCount(0);
      expect(await page.evaluate(() => window.gpuDemo.errors)).toEqual([]);
      expect(errors).toEqual([]);
    }
  });
}
