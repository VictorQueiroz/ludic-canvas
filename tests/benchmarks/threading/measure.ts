// Measures the threading prototype in a production build. An operator runs it by hand; CI does not.
//
//   node tests/benchmarks/threading/measure.ts [chrome|webkit|firefox] [output.json] [repeats]
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { cpus, platform, release, totalmem } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium, firefox, webkit } from '@playwright/test';
import type { Page } from '@playwright/test';
import { build } from 'vite';
import type { Options, run } from './page.ts';
import type { RootsOptions, runRoots } from './roots.ts';

const [browserName = 'chrome', output, times = '3'] = process.argv.slice(2);
const root = resolve(import.meta.dirname, '../../..');
const out = resolve(root, 'build/threading');
await build({
  configFile: false,
  root: import.meta.dirname,
  logLevel: 'error',
  resolve: { alias: { 'ludic-canvas/core': resolve(root, 'src/core.ts') } },
  oxc: { jsx: { runtime: 'automatic', importSource: 'react' } },
  worker: { format: 'es' },
  build: { outDir: out, emptyOutDir: true, target: 'es2023', assetsInlineLimit: 0 },
});
const types: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.png': 'image/png',
};
/** Isolation is per response: `/plain/` serves the same files without it. */
const server = createServer((request, response) => {
  const path = (request.url ?? '/').replace(/^\/plain/, '').replace(/\?.*/, '');
  const file = join(out, path.endsWith('/') ? `${path}index.html` : path);
  if (!file.startsWith(out)) return response.writeHead(403).end();
  try {
    const body = readFileSync(file);
    response.writeHead(200, {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      ...(request.url?.startsWith('/plain')
        ? {}
        : { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }),
    });
    return response.end(body);
  } catch {
    return response.writeHead(404).end();
  }
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('No port');
const origin = `http://127.0.0.1:${address.port}`;

const engine = { chrome: chromium, webkit, firefox }[browserName];
if (!engine) throw new Error('Expected chrome, webkit or firefox');
const browser = await engine.launch(browserName === 'chrome' ? { channel: 'chrome', headless: true } : {});
type Result = Awaited<ReturnType<typeof run>>;

async function open(path = '/'): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 }, deviceScaleFactor: 2 });
  page.on('pageerror', (error) => console.error(error));
  await page.goto(origin + path);
  return page;
}
async function once(options: Options, path?: string): Promise<Result> {
  const page = await open(path);
  try {
    return await page.evaluate((value) => (Reflect.get(window, 'run') as typeof run)(value), options);
  } finally {
    await page.close();
  }
}

/** Records the composited page and compares the step in the canvas with the step beside it. */
async function recorded(options: Options) {
  const page = await open();
  const session = await page.context().newCDPSession(page);
  const frames: string[] = [];
  session.on('Page.screencastFrame', ({ data, sessionId }) => {
    frames.push(data);
    session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await session.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await page.evaluate((value) => (Reflect.get(window, 'run') as typeof run)(value), options);
  await session.send('Page.stopScreencast');
  const lag = await page.evaluate(async (images) => {
    const context = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('No 2D context');
    const found: number[] = [];
    for (const image of images) {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
      const ratio = bitmap.width / innerWidth;
      const read = (x: number, y: number) => {
        context.drawImage(bitmap, -Math.floor(x * ratio), -Math.floor(y * ratio));
        const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
        return Math.abs(b - 128) < 3 ? r + g * 256 : undefined;
      };
      const beside = read(1040, 20);
      const inside = read(2, 2);
      if (beside && inside !== undefined) found.push(beside - inside);
    }
    return found;
  }, frames);
  await page.close();
  const counts: Record<string, number> = {};
  for (const value of lag) counts[value] = (counts[value] ?? 0) + 1;
  return { mode: options.mode, workload: options.workload, recordedFrames: lag.length, stepsBehind: counts };
}

const modes = ['page', 'replay', 'shared', 'worker'] as const;
const workloads = ['telemetry', 'scroll'] as const;
const blocked = { block: { ms: 40, every: 100 } };
const conditions: Record<string, Partial<Options>> = {
  quiet: {},
  'page blocked 40 of every 100 ms': blocked,
  'animating, page blocked 40 of every 100 ms': { ...blocked, animate: true },
  'every core busy': { burn: cpus().length },
};
const results: (Result & { condition: string })[] = [];
const repeats = Number(times);
// Rotating the order keeps one mode from always running on the warmest machine.
for (let repeat = 0; repeat < repeats; repeat++)
  for (const [condition, extra] of Object.entries(conditions))
    for (const workload of workloads)
      for (let index = 0; index < modes.length; index++) {
        const mode = modes[(index + repeat) % modes.length];
        if (mode) results.push({ ...(await once({ mode, workload, frames: 60, ...extra })), condition });
      }

/** Every mode must show the page mode's picture. Counts color channels that differ, and the largest difference. */
async function compared(workload: Options['workload']) {
  const images: string[] = [];
  for (const mode of modes) {
    const page = await open();
    await page.evaluate((value) => (Reflect.get(window, 'run') as typeof run)(value), { mode, workload, frames: 40 });
    images.push((await page.screenshot()).toString('base64'));
    await page.close();
  }
  const page = await open();
  const differences = await page.evaluate(async (list) => {
    const decoded = [];
    for (const image of list) {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${image}`)).blob());
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      if (!context) throw new Error('No 2D context');
      context.drawImage(bitmap, 0, 0);
      decoded.push(context.getImageData(0, 0, bitmap.width, bitmap.height).data);
    }
    const [first] = decoded;
    return decoded.map((pixels) => {
      let channels = 0;
      let largest = 0;
      pixels.forEach((value, index) => {
        const difference = Math.abs(value - (first?.[index] ?? 0));
        if (difference) channels++;
        largest = Math.max(largest, difference);
      });
      return { channels, largest };
    });
  }, images);
  await page.close();
  return Object.fromEntries(modes.map((mode, index) => [mode, differences[index]]));
}
const pixels = { telemetry: await compared('telemetry'), scroll: await compared('scroll') };

async function roots(options: RootsOptions) {
  const page = await open();
  try {
    return await page.evaluate((value) => (Reflect.get(window, 'runRoots') as typeof runRoots)(value), options);
  } finally {
    await page.close();
  }
}
const several = [];
for (const count of [1, 8, 20])
  for (const shared of [false, true]) several.push(await roots({ count, shared, frames: 20 }));
const failures = {
  oneThrows: await roots({ count: 4, shared: true, frames: 20, throwAt: { root: 1, step: 5 } }),
  contextLost: await roots({ count: 4, shared: true, frames: 20, loseAt: 5 }),
};

// Chrome answers after its next collection, so ask for all of them together.
const memory: Record<string, number | undefined> = {};
if (browserName === 'chrome')
  await Promise.all(
    (['page', 'replay', 'worker'] as const).map(async (mode) => {
      memory[mode] = (await once({ mode, workload: 'telemetry', frames: 30, memory: true })).memory;
    }),
  );
const plain = [];
for (const mode of ['page', 'replay', 'worker'] as const)
  plain.push(await once({ mode, workload: 'telemetry', frames: 30 }, '/plain/'));
const recordings = [];
if (browserName === 'chrome')
  for (const mode of modes) recordings.push(await recorded({ mode, workload: 'scroll', frames: 120, sync: true }));

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
const rows = [];
for (const condition of Object.keys(conditions))
  for (const workload of workloads)
    for (const mode of modes) {
      const same = results.filter(
        (result) => result.condition === condition && result.workload === workload && result.mode === mode,
      );
      const pick = (read: (result: Result) => number | undefined) =>
        Number(median(same.map((result) => read(result) ?? NaN)).toFixed(2));
      rows.push({
        condition,
        workload,
        mode,
        'page ms p50': pick((r) => r.pageMs?.p50),
        'page ms p95': pick((r) => r.pageMs?.p95),
        'worker ms p50': pick((r) => r.drawMs?.p50),
        'input→submit p50': pick((r) => r.inputToSubmit?.p50),
        'p95 ': pick((r) => r.inputToSubmit?.p95),
        'drawn/s': pick((r) => (r.framesDrawn / r.elapsed) * 1000),
        'gap p95': pick((r) => r.drawGap.p95),
        startup: pick((r) => r.startup),
      });
    }
console.table(rows);
const sizes = readdirSync(join(out, 'assets')).map((name) => {
  const bytes = readFileSync(join(out, 'assets', name));
  return { name, bytes: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length };
});
const report = {
  recordedAt: new Date().toISOString(),
  environment: {
    browser: `${browserName} ${browser.version()}`,
    headless: true,
    cpu: cpus()[0]?.model,
    cores: cpus().length,
    memory: totalmem(),
    os: `${platform()} ${release()}`,
  },
  repeats,
  rows,
  pixelsAgainstPageMode: pixels,
  severalRoots: several,
  failures,
  memory,
  withoutIsolation: plain.map(({ mode, isolated, framesDrawn }) => ({ mode, isolated, framesDrawn })),
  recordings,
  sizes,
  results,
};
console.log(JSON.stringify({ ...report, rows: undefined, results: undefined }, null, 1));
if (output) {
  mkdirSync(resolve(output, '..'), { recursive: true });
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
}
await browser.close();
server.close();
