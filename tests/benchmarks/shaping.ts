import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, release, totalmem } from 'node:os';
import { chromium } from '@playwright/test';
import { blankPage, comparison } from '../support/shaping-comparison.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const report = {
  date: new Date().toISOString(),
  revision: git('rev-parse', 'HEAD'),
  dirty: Boolean(git('status', '--porcelain')),
  environment: {
    os: process.platform,
    release: release(),
    arch: process.arch,
    cpu: cpus()[0]?.model,
    ram: totalmem(),
    node: process.version,
  },
};
const browser = await chromium.launch({ channel: 'chrome' });
async function trial(mode: 'atlas' | 'shaping') {
  const page = await browser.newPage();
  try {
    const session = await page.context().newCDPSession(page);
    await blankPage(page);
    const heapBefore = await session.send('Runtime.getHeapUsage');
    const handle = await comparison(page, mode);
    const heapAfterCold = await session.send('Runtime.getHeapUsage');
    const cold = await handle.evaluate(({ output, loadMs, firstMs }) => ({ output, loadMs, firstMs }));
    const resources = await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .flatMap((entry) =>
          entry instanceof PerformanceResourceTiming
            ? [{ path: new URL(entry.name).pathname, bytes: entry.transferSize }]
            : [],
        ),
    );
    const iterations = 200;
    const samples = await handle.evaluate((result, n) => {
      result.warm(n);
      return Array.from({ length: 15 }, () => result.warm(n));
    }, iterations);
    const heapAfterWarm = await session.send('Runtime.getHeapUsage');
    return {
      mode,
      ...cold,
      resources,
      transferBytes: resources.reduce((n, r) => n + r.bytes, 0),
      heapBefore,
      heapAfterCold,
      heapAfterWarm,
      iterations,
      samples,
    };
  } finally {
    await page.close();
  }
}
try {
  const trials = [];
  for (const mode of ['atlas', 'shaping', 'shaping', 'atlas'] as const) trials.push(await trial(mode));
  await mkdir('build/benchmarks', { recursive: true });
  const path = 'build/benchmarks/shaping-' + report.date.replaceAll(':', '-') + '.json';
  await writeFile(path, JSON.stringify({ ...report, chrome: browser.version(), trials }, null, 2) + '\n');
  console.log(path);
} finally {
  await browser.close();
}
