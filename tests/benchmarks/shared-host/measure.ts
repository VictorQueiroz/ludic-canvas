// Compares roots that share a host with roots that each have a context. An operator runs it by hand; CI does not.
//
//   node tests/benchmarks/shared-host/measure.ts [chrome|webkit|firefox] [output.json] [repeats]
import { writeFileSync } from 'node:fs';
import { cpus, loadavg, platform, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { chromium, firefox, webkit } from '@playwright/test';
import { buildPage, serve } from '../threading/serve.ts';
import type { Measured, Options, measure } from './page.tsx';

const [name = 'chrome', output, times = '5'] = process.argv.slice(2);
const engine = { chrome: chromium, webkit, firefox }[name];
if (!engine) throw new Error('Expected chrome, webkit or firefox');
const out = resolve(import.meta.dirname, '../../../build/shared-host');
await buildPage(import.meta.dirname, out);
const { origin, close } = await serve(out);
const browser = await engine.launch(name === 'chrome' ? { channel: 'chrome' } : {});
const middle = (values: number[]) => values.toSorted((a, b) => a - b)[values.length >> 1] ?? 0;

const rows = [];
// Other work on the machine slows both modes. Keep what it was with the results.
const load = [loadavg()];
try {
  for (const { count, width, height } of [
    { count: 1, width: 240, height: 168 },
    { count: 8, width: 240, height: 168 },
    { count: 20, width: 240, height: 168 },
    { count: 1, width: 1000, height: 700 },
    { count: 4, width: 1000, height: 700 },
  ]) {
    const runs: Record<'separate' | 'shared', Measured[]> = { separate: [], shared: [] };
    // Alternate, so that a busy moment of the machine does not fall on one side only.
    for (let i = 0; i < Number(times); i++)
      for (const mode of ['separate', 'shared'] as const) {
        const page = await browser.newPage({ viewport: { width: 1300, height: 900 }, deviceScaleFactor: 2 });
        page.on('pageerror', (error) => console.error(error));
        await page.goto(origin);
        const options: Options = { count, width, height, shared: mode === 'shared', renderer: 'webgl2', frames: 120 };
        runs[mode].push(
          await page.evaluate((value) => (Reflect.get(window, 'measure') as typeof measure)(value), options),
        );
        await page.close();
      }
    for (const mode of ['separate', 'shared'] as const) {
      const all = runs[mode];
      const value = (key: keyof Measured) => Number(middle(all.map((run) => run[key])).toFixed(3));
      const row = {
        roots: count,
        canvas: `${width * 2}x${height * 2}`,
        mode,
        startup: value('startup'),
        frameMsPerRoot: value('frameMsPerRoot'),
        copyMsPerRoot: value('copyMsPerRoot'),
        frameInterval: value('frameInterval'),
        idleMsPerFrame: value('idleMsPerFrame'),
        contextsLost: value('contextsLost'),
        blank: value('blank'),
      };
      console.log(JSON.stringify(row));
      rows.push({ ...row, runs: all });
    }
  }
} finally {
  load.push(loadavg());
  await browser.close();
  close();
}
const environment = {
  browser: `${name} ${browser.version()}`,
  headless: true,
  cpu: cpus()[0]?.model,
  cores: cpus().length,
  memory: totalmem(),
  os: `${platform()} ${release()}`,
  load,
};
if (output)
  writeFileSync(
    output,
    `${JSON.stringify({ recordedAt: new Date().toISOString(), environment, repeats: Number(times), rows }, null, 2)}\n`,
  );
