// Measures the packaged renderer on the page and in its worker. An operator runs it by hand; CI does not.
//
//   node tests/benchmarks/threading/package/measure.ts [chrome|chromium|webkit|firefox] [output.json] [repeats]
//
// Three repeats take about a minute and need a quiet machine.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium, firefox, webkit, type Page } from '@playwright/test';
import { buildPage, serve } from '../serve.ts';

const [browserName = 'chrome', output, times = '3'] = process.argv.slice(2);
const engine = { chrome: chromium, chromium, webkit, firefox }[browserName];
if (!engine) throw new Error('Expected chrome, chromium, webkit or firefox');
const site = mkdtempSync(join(tmpdir(), 'ludic-threading-'));
await buildPage(import.meta.dirname, site);
const { origin, close } = await serve(site);
const browser = await engine.launch(browserName === 'chrome' ? { channel: 'chrome' } : {});

/** Records when each picture was submitted, on the thread that draws it. */
function record() {
  const pictures: number[] = [];
  Object.assign(globalThis, { pictures });
  const gl = WebGL2RenderingContext.prototype;
  const { drawElements, drawArrays, drawElementsInstanced, drawArraysInstanced } = gl;
  let last = -Infinity;
  const note = () => {
    const now = performance.now();
    // One picture takes several calls, less than 3 ms apart.
    if (now - last > 3) pictures.push(now + performance.timeOrigin);
    last = now;
  };
  gl.drawElements = function (...call) {
    note();
    drawElements.apply(this, call);
  };
  gl.drawArrays = function (...call) {
    note();
    drawArrays.apply(this, call);
  };
  gl.drawElementsInstanced = function (...call) {
    note();
    drawElementsInstanced.apply(this, call);
  };
  gl.drawArraysInstanced = function (...call) {
    note();
    drawArraysInstanced.apply(this, call);
  };
}

const recordedPictures = () => Reflect.get(globalThis, 'pictures') as number[];

const loads = {
  free: undefined,
  'blocked 40 of every 100 ms': [50, 40, 100],
  'blocked once for 1000 ms': [100, 1000],
} as const;
type Condition = keyof typeof loads;
const variants = ['page', 'worker'] as const;

async function run(variant: (typeof variants)[number], condition: Condition) {
  const page: Page = await browser.newPage({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 2 });
  page.on('pageerror', (error) => console.error(error));
  await page.goto(`${origin}/?${variant}`);
  await page.waitForFunction(() => 'bench' in window);
  const { startup, info } = await page.evaluate(() => ({ startup: window.bench.startup, info: window.bench.info }));
  if ((info?.backend === 'compositor') !== (variant === 'worker')) throw new Error(JSON.stringify(info));
  const worker = page.workers()[0];
  if (variant === 'worker' && !worker) throw new Error('No worker');
  await (variant === 'worker' && worker ? worker.evaluate(record) : page.evaluate(record));
  await page.waitForTimeout(300);
  const result = await page.evaluate(async (load) => {
    const begin = performance.timeOrigin + performance.now();
    window.bench.start();
    if (load) window.bench.load(load[0], load[1], load[2]);
    await new Promise((done) => setTimeout(done, 2300));
    return { begin, frames: window.bench.frames, offset: window.bench.offset() };
  }, loads[condition]);
  const recorded = await (variant === 'worker' && worker
    ? worker.evaluate(recordedPictures)
    : page.evaluate(recordedPictures));
  const pictures = recorded.filter((at) => at >= result.begin && at < result.begin + 2000);
  await page.close();
  const gaps = pictures.slice(1).map((at, index) => at - (pictures[index] ?? at));
  return { variant, condition, startup, offset: result.offset, pageMs: result.frames, pictures: pictures.length, gaps };
}

const runs: Awaited<ReturnType<typeof run>>[] = [];
for (let repeat = 0; repeat < Number(times); repeat++)
  for (const condition of Object.keys(loads) as Condition[])
    // Alternated, so that neither always runs on the warmer machine.
    for (const variant of repeat % 2 ? variants.toReversed() : variants) runs.push(await run(variant, condition));

const round = (value: number) => Number(value.toFixed(2));
const quantile = (values: number[], q: number) =>
  round(values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))] ?? NaN);
const rows = (Object.keys(loads) as Condition[]).flatMap((condition) =>
  variants.map((variant) => {
    const same = runs.filter((run) => run.condition === condition && run.variant === variant);
    const gaps = same.flatMap((run) => run.gaps);
    const pageMs = same.flatMap((run) => run.pageMs);
    return {
      condition,
      variant,
      pictures: quantile(
        same.map((run) => run.pictures),
        0.5,
      ),
      gapP50: quantile(gaps, 0.5),
      gapP95: quantile(gaps, 0.95),
      longestPerRun: same.map((run) => round(Math.max(...run.gaps))),
      pageP50: quantile(pageMs, 0.5),
      pageP95: quantile(pageMs, 0.95),
      startupPerRun: same.map((run) => round(run.startup)),
      offsetPerRun: same.map((run) => round(run.offset)),
    };
  }),
);
console.table(
  rows.map((row) => ({
    ...row,
    longestPerRun: row.longestPerRun.join(' '),
    startupPerRun: row.startupPerRun.join(' '),
    offsetPerRun: row.offsetPerRun.join(' '),
  })),
);
const files = readdirSync(join(site, 'assets')).filter((name) => /worker|compositor/.test(name));
const download = Object.fromEntries(
  files.map((name) => [name.replace(/-[\w-]{8}\./, '.'), gzipSync(readFileSync(join(site, 'assets', name))).length]),
);
console.log(download);
if (output)
  writeFileSync(
    output,
    `${JSON.stringify({ browser: `${browserName} ${browser.version()}`, machine: `${platform()} ${release()}, ${cpus()[0]?.model}`, repeats: Number(times), gzipBytes: download, rows, runs: runs.map((run) => ({ ...run, gaps: run.gaps.map(round), pageMs: run.pageMs.map(round) })) })}\n`,
  );
await browser.close();
close();
