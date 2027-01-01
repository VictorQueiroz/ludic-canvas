import { platform, release } from 'node:os';
import { test, type Page } from '@playwright/test';

declare global {
  interface Window {
    probeAdapter?: Pick<GPUAdapterInfo, 'vendor' | 'architecture' | 'description' | 'isFallbackAdapter'>;
  }
}

export async function observeAdapter(page: Page) {
  await page.addInitScript(() => {
    if (navigator.gpu === undefined) return;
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
}

type Thread = 'local' | 'worker';
export async function graphicsReport(
  page: Page,
  renderer: string,
  effective: { backend: string; features: readonly string[] },
  requestedThread: Thread = 'local',
  thread: Thread = 'local',
  features: readonly string[] = [],
) {
  const browser = page.context().browser();
  const adapter = await page.evaluate((backend) => {
    if (backend === 'webgpu') return window.probeAdapter ?? 'unreported';
    if (backend === 'canvas2d') return 'not exposed by Canvas2D';
    const canvas = document.querySelector('canvas');
    const gl = backend === 'webgl1' ? canvas?.getContext('webgl') : canvas?.getContext('webgl2');
    const debug = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl && debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : 'unreported';
  }, effective.backend);
  await test.info().attach('graphics', {
    contentType: 'application/json',
    body: JSON.stringify({
      requested: { renderer, thread: requestedThread, features },
      effective: { renderer: effective.backend, thread, features: effective.features },
      adapter,
      browser: { name: browser?.browserType().name(), version: browser?.version() },
      os: { platform: platform(), release: release() },
    }),
  });
}

export async function motionReport(page: Page, worker: boolean, threaded: boolean) {
  await graphicsReport(
    page,
    'canvas2d',
    { backend: 'canvas2d', features: threaded ? ['OffscreenCanvas'] : [] },
    worker ? 'worker' : 'local',
    threaded ? 'worker' : 'local',
    worker ? ['OffscreenCanvas'] : [],
  );
}
