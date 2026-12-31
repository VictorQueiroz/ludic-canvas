import { test, expect } from '@playwright/test';
import { decodeScreenshot } from './rendered-pixels.ts';
import { present } from '../../src/present.ts';

declare global {
  interface Window {
    probeAdapter?: Pick<GPUAdapterInfo, 'vendor' | 'architecture' | 'description' | 'isFallbackAdapter'>;
  }
}

const hardware = process.env.LUDIC_GPU_PROBE === 'hardware';
const sample = hardware || process.env.LUDIC_GPU_PROBE === 'software';
test.use({
  launchOptions: {
    args: hardware
      ? ['--enable-features=Vulkan', '--use-angle=vulkan', '--enable-unsafe-webgpu']
      : [
          '--enable-unsafe-webgpu',
          '--use-angle=swiftshader',
          '--use-vulkan=swiftshader',
          '--enable-features=Vulkan',
          '--ignore-gpu-blocklist',
        ],
  },
});
for (let block = 0; block < (sample ? 5 : 1); block++) {
  test('compare WebGPU color precision ' + block, async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'Chromium WebGPU probe');
    await page.addInitScript(() => {
      if (!navigator.gpu) return;
      const request = navigator.gpu.requestAdapter.bind(navigator.gpu);
      navigator.gpu.requestAdapter = async (options) => {
        const adapter = await request(options);
        if (adapter) {
          const { vendor, architecture, description, isFallbackAdapter } = adapter.info;
          window.probeAdapter = { vendor, architecture, description, isFallbackAdapter };
          if (location.search === '?full') {
            const features = new Set(adapter.features);
            features.delete('shader-f16');
            Object.defineProperty(adapter, 'features', { value: features });
          }
        }
        return adapter;
      };
    });
    const images: Buffer[] = [];
    for (const full of block % 2 ? [false, true] : [true, false]) {
      await page.goto('/tests/browser/webgpu/' + (full ? '?full' : ''));
      await expect(page.locator('output')).toHaveText('WebGPU');
      const report = await page.evaluate(async (sample) => {
        const demo = window.gpuDemo;
        const times: number[] = [];
        let calls = 0;
        for (let i = 0; i < (sample ? 140 : 3); i++) {
          await new Promise(requestAnimationFrame);
          demo.invalidate();
          const start = performance.now();
          calls = demo.frame().drawCalls;
          if (i >= (sample ? 20 : 1)) times.push(performance.now() - start);
        }
        times.sort((a, b) => a - b);
        return {
          adapter: window.probeAdapter,
          features: demo.info?.features,
          calls,
          errors: demo.errors,
          losses: demo.losses(),
          n: times.length,
          p50: times[Math.ceil(times.length * 0.5) - 1],
          p95: times[Math.ceil(times.length * 0.95) - 1],
        };
      }, sample);
      console.log('precision', block, full ? 'full' : 'preferred', report);
      if (hardware) expect(present(report.adapter, 'probed adapter').isFallbackAdapter).toBe(false);
      expect(report.errors).toEqual([]);
      expect(report.calls).toBeGreaterThan(1);
      if (full) expect(present(report.features, 'renderer features')).not.toContain('shader-f16');
      images.push(decodeScreenshot(await page.locator('canvas').screenshot()).pixels);
    }
    expect(present(images[0], 'images entry').length).toBe(present(images[1], 'images entry').length);
    let changed = 0,
      max = 0;
    present(images[0], 'images entry').forEach((v, i) => {
      const difference = Math.abs(present(present(images[1], 'images entry')[i], 'images entry') - v);
      if (difference) changed++;
      max = Math.max(max, difference);
    });
    console.log('channel deltas', block, { changed, max });
    expect(max).toBeLessThanOrEqual(1);
  });
}
