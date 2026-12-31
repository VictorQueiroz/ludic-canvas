import { test, expect } from '@playwright/test';
import { renderedColors } from './rendered-pixels.ts';

test.skip(({ browserName }) => browserName !== 'chromium', 'Requires Chromium software WebGPU');
test.use({
  launchOptions: {
    args: [
      '--enable-unsafe-webgpu',
      '--use-angle=swiftshader',
      '--use-vulkan=swiftshader',
      '--enable-features=Vulkan',
      '--ignore-gpu-blocklist',
    ],
  },
});
test('WebGPU paints batched primitives, clips, updates live images and releases the surface', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses the Chromium software adapter');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/tests/browser/webgpu/');
  await expect(page.locator('output')).toHaveText('WebGPU');
  const frame = () => page.evaluate(() => (window as any).gpuDemo.frame());
  await expect.poll(async () => (await frame()).drawCalls).toBeGreaterThan(1);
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
  await page.evaluate(() => (window as any).gpuDemo.update());
  expect((await frame()).textureBytes).toBe(16 * 8 * 4);
  expect((await renderedColors(page, { x: 100, y: 0, width: 100, height: 100 }, [[0, 255, 255]])).counts[0]).toBe(
    10000,
  );
  await page.evaluate(() => (window as any).gpuDemo.invalidate());
  expect((await frame()).textureBytes).toBe(16 * 8 * 4);
  expect((await renderedColors(page, { x: 100, y: 0, width: 100, height: 100 }, [[0, 0, 255]])).counts[0]).toBe(10000);
  await page.evaluate(() => (window as any).gpuDemo.showScroll());
  await expect
    .poll(async () => {
      await frame();
      return page.evaluate(() => (window as any).gpuDemo.diagnostics());
    })
    .toMatchObject([
      { label: 'Canvas rows', presentation: 'canvas', tiles: 0, canvasReason: expect.stringContaining('WebGL') },
    ]);
  await page.evaluate(() => (window as any).gpuDemo.lose());
  await expect.poll(() => page.evaluate(() => (window as any).gpuDemo.losses())).toBe(1);
  expect(await frame()).toMatchObject({ contextLost: true, drawCalls: 0, textureBytes: 0 });
  expect(await page.evaluate(() => (window as any).gpuDemo.recreate())).toBe(true);
  expect((await renderedColors(page, { x: 0, y: 0, width: 360, height: 100 }, [[204, 136, 68]])).counts[0]).toBe(36000);
  expect(await page.evaluate(() => (window as any).gpuDemo.errors)).toEqual([]);
  expect(errors).toEqual([]);
});

test('automatic selection upgrades dedicated canvas scrolling and falls back before claiming the surface', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses the Chromium software adapter');
  await page.goto('/tests/browser/');
  await expect(page.getByRole('button', { name: 'Below', exact: true })).toBeVisible();
  const results = await page.evaluate(async () => {
    const { createUI } = (window as any).contract;
    async function render(context?: WebGLRenderingContext) {
      const canvas = (context?.canvas as HTMLCanvasElement | undefined) ?? document.createElement('canvas');
      document.body.append(canvas);
      const ui = await createUI({ canvas, context, renderer: 'auto', scrollMode: 'canvas', autoStart: false });
      try {
        const actual = canvas.getContext('webgpu') ? 'webgpu' : canvas.getContext('webgl2') ? 'webgl2' : 'webgl1';
        if (actual !== ui.rendererInfo.backend) throw new Error('Renderer mismatch');
        return ui.rendererInfo;
      } finally {
        ui.destroy();
        canvas.remove();
      }
    }
    const first = await render();
    const shared = document.createElement('canvas').getContext('webgl')!;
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
  await expect(page.getByRole('button', { name: 'Below', exact: true })).toBeVisible();
  const result = await page.evaluate(async () => {
    const { createUI } = (window as any).contract;
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const abort = new AbortController();
    let attempts = 0;
    const original = canvas.getContext.bind(canvas);
    canvas.getContext = new Proxy(original, {
      apply(target, self, args) {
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
  await expect(page.getByRole('button', { name: 'Below', exact: true })).toBeVisible();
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
    const { createUI } = (window as any).contract;
    const error = await createUI({ canvas, renderer: 'auto', scrollMode: 'canvas', autoStart: false }).then(
      (root: any) => {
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
