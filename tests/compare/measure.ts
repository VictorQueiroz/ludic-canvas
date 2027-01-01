/**
 * Measures the same interface in React DOM and in Ludic Canvas: node tests/compare/measure.ts
 * Builds the page for production first, because development React would be most of the time. See docs/PERFORMANCE.md.
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build, preview } from 'vite';
import { scenes } from './names.ts';

const { values } = parseArgs({
  options: {
    surfaces: { type: 'string', default: 'dom,webgl1,webgl2,webgpu' },
    scenes: { type: 'string', default: scenes.join(',') },
    repeats: { type: 'string', default: '3' },
    frames: { type: 'string', default: '120' },
    query: { type: 'string', default: '' },
    output: { type: 'string' },
    screenshots: { type: 'string' },
    hardware: { type: 'boolean', default: false },
    headed: { type: 'boolean', default: false },
  },
});
const frames = Number(values.frames);
const root = fileURLToPath(new URL('../..', import.meta.url));
const config = {
  root,
  configFile: `${root}/vite.browser.config.ts`,
  logLevel: 'error' as const,
  build: { outDir: 'build/compare', emptyOutDir: true, rollupOptions: { input: `${root}/tests/compare/index.html` } },
};
await build(config);
const server = await preview({ ...config, preview: { host: '127.0.0.1', port: 6175, strictPort: true } });
const url = 'http://127.0.0.1:6175/tests/compare/';
const software = ['--use-angle=swiftshader', '--use-vulkan=swiftshader'];
const args = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'];

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? NaN;
type Sample = { scene: string; surface: string; repeat: number; renderer: string } & Record<string, number | string>;
const samples: Sample[] = [];

for (let repeat = 0; repeat < Number(values.repeats); repeat++)
  for (const scene of values.scenes.split(',')) {
    const surfaces = values.surfaces.split(',');
    // Turn the order round each time, so that a machine slowing down does not favor one side.
    if (repeat % 2) surfaces.reverse();
    for (const surface of surfaces) {
      // A browser of its own, so that process times belong to this page alone.
      const browser = await chromium.launch({
        headless: !values.headed,
        args: values.hardware ? ['--enable-unsafe-webgpu'] : [...args, ...software],
      });
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
        await page.goto(`${url}?scene=${scene}&surface=${surface}${values.query}`);
        await page.waitForFunction(() => window.domComparison?.ready, undefined, { timeout: 30_000 });
        const tab = await page.context().newCDPSession(page);
        const whole = await browser.newBrowserCDPSession();
        await tab.send('Performance.enable');
        const read = async () => {
          const { metrics } = await tab.send('Performance.getMetrics');
          const { processInfo } = await whole.send('SystemInfo.getProcessInfo');
          const cpu = (type?: string) =>
            processInfo.filter((p) => !type || p.type === type).reduce((sum, p) => sum + p.cpuTime, 0);
          const metric = (name: string) => metrics.find((m) => m.name === name)?.value ?? NaN;
          return {
            main: metric('TaskDuration'),
            script: metric('ScriptDuration'),
            style: metric('RecalcStyleDuration') + metric('LayoutDuration'),
            page: cpu('renderer'),
            gpu: cpu('GPU'),
            all: cpu(),
          };
        };
        const before = await read();
        const times = await page.evaluate((count) => window.domComparison.run(count), frames);
        const after = await read();
        const result = await page.evaluate(() => ({
          renderer: window.domComparison.renderer,
          errors: window.domComparison.errors,
          elements: document.querySelectorAll('#stage *').length,
        }));
        if (result.errors.length) throw new Error(`${surface}: ${result.errors.join('; ')}`);
        const sample: Sample = { scene, surface, repeat, renderer: result.renderer, elements: result.elements };
        for (const key of ['main', 'script', 'style', 'page', 'gpu', 'all'] as const)
          sample[key] = ((after[key] - before[key]) * 1000) / frames;
        sample['interval'] = ((times.at(-1) ?? 0) - (times[0] ?? 0)) / (times.length - 1);
        samples.push(sample);
        if (values.screenshots && !repeat)
          await page.screenshot({ path: `${values.screenshots}/${scene}-${surface}.png` });
      } finally {
        await browser.close();
      }
    }
  }

await server.close();
if (values.output) writeFileSync(values.output, JSON.stringify(samples, null, 2));
console.log(`Median milliseconds per frame over ${values.repeats} runs of ${frames} frames`);
for (const scene of values.scenes.split(','))
  console.table(
    Object.fromEntries(
      values.surfaces.split(',').map((surface) => {
        const own = samples.filter((s) => s.scene === scene && s.surface === surface);
        const keys = ['main', 'script', 'style', 'page', 'gpu', 'all', 'interval', 'elements'];
        return [
          `${scene} ${surface}`,
          Object.fromEntries(keys.map((key) => [key, Number(median(own.map((s) => Number(s[key]))).toFixed(2))])),
        ];
      }),
    ),
  );
