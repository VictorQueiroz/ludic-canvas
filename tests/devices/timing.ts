#!/usr/bin/env node
// Times the HUD workloads on one machine in rotated, paired blocks and applies the rules of
// docs/COMPARISONS.md. It says what this machine can tell apart. It is not hardware evidence.
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, platform, release } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { present } from '../../src/present.ts';
import { array, expectShape, number, object, string } from '../../tools/lib/json.ts';
import { classify, type Observation } from '../../tools/qualification/contrast.ts';
import { p95 } from '../../tools/qualification/paired-hud.ts';

const variants = ['release', 'head', 'slowed'] as const;
type Variant = (typeof variants)[number];
const blocks = 5;
// Large enough to see on a busy runner, small enough that a frame still fits in 16.7 ms.
const slowdownMs = 4;
const isReport = object({
  revision: string,
  errors: array(string),
  environment: object({ gpu: string, userAgent: string }),
  results: array(
    object({
      workload: string,
      cpuFrameMs: object({ samples: array(number) }),
      frameIntervalMs: object({ samples: array(number) }),
    }),
  ),
});

const { values } = parseArgs({
  options: { release: { type: 'string' }, head: { type: 'string' }, output: { type: 'string' } },
});
if (!values.release || !values.head || !values.output)
  throw new Error('Usage: node tests/devices/timing.ts --release URL --head URL --output DIR');
const output = values.output;
const site: Record<Variant, string> = { release: values.release, head: values.head, slowed: values.head };
mkdirSync(output, { recursive: true });

const rows: (Observation<Variant> & { workload: string })[] = [];
const environments = new Set<string>();
// Headless Chromium draws in software everywhere. A window gives the macOS runner its virtual GPU.
const browser = await chromium.launch({
  headless: platform() !== 'darwin',
  args: [
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    `--use-angle=${platform() === 'darwin' ? 'metal' : 'swiftshader'}`,
  ],
});
try {
  for (let block = 0; block < blocks; block++)
    for (let turn = 0; turn < variants.length; turn++) {
      const cell = variants[(block + turn) % variants.length];
      if (!cell) throw new Error('Unknown variant');
      const page = await browser.newPage({
        viewport: { width: 640, height: 480 },
      });
      if (cell === 'slowed')
        await page.addInitScript((cost) => {
          // One fixed delay in the first draw of every frame.
          let last: CSSNumberish | null = -1;
          for (const name of ['drawArrays', 'drawElements'] as const) {
            const draw = WebGLRenderingContext.prototype[name] as (...args: unknown[]) => void;
            Object.assign(WebGLRenderingContext.prototype, {
              [name](this: WebGLRenderingContext, ...args: unknown[]) {
                const frame = document.timeline.currentTime;
                if (frame !== last) for (const until = performance.now() + cost; performance.now() < until;);
                last = frame;
                return draw.apply(this, args);
              },
            });
          }
        }, slowdownMs);
      await page.goto(new URL('performance/', site[cell]).href);
      await page.waitForFunction(() => 'ludicPerformance' in window);
      const order = block % 2 ? ('reverse' as const) : ('forward' as const);
      const report: unknown = await page.evaluate(
        (order) =>
          window.ludicPerformance.run({
            suite: 'hud-v1',
            sampleFrames: 120,
            warmupFrames: 20,
            lifecycleCycles: 5,
            order,
            execution: 'ci-software-rendering',
            hardwareLabel: 'shared-runner',
          }),
        order,
      );
      await page.close();
      writeFileSync(join(output, `block-${block}-${cell}.json`), JSON.stringify(report) + '\n');
      const { results, errors, environment } = expectShape(report, isReport, 'performance report');
      if (errors.length) throw new Error(`${cell} reported: ${errors.join('; ')}`);
      environments.add(JSON.stringify(environment));
      for (const { workload, cpuFrameMs, frameIntervalMs } of results) {
        const cpu = p95(cpuFrameMs.samples, 120);
        rows.push({
          block,
          cell,
          workload,
          configuration: workload,
          fallback: false,
          profile: false,
          primary: cpu,
          guards: { cpu, intervalP95Ms: p95(frameIntervalMs.samples, 119) },
        });
      }
      console.log(`block ${block + 1} ${cell} done`);
    }
} finally {
  await browser.close();
}
if (environments.size !== 1) throw new Error('The environment changed between runs');

const comparisons = Object.fromEntries(
  [...new Set(rows.map(({ workload }) => workload))].map((workload) => {
    const own = rows.filter((row) => row.workload === workload);
    const per = (read: (row: (typeof own)[number]) => number) => {
      const values = (cell: Variant) => own.filter((row) => row.cell === cell).map(read);
      return { release: values('release'), head: values('head'), slowed: values('slowed') };
    };
    const against = (control: Variant, candidate: Variant) => {
      // A target without an approved limit allows 110% of its highest control, rounded up to 0.1 ms.
      const highest = Math.max(...own.filter((row) => row.cell === control).map((row) => row.primary));
      return classify(own, control, candidate, {
        blocks,
        required: 4,
        gain: 0.1,
        maxSpread: 0.15,
        ceilings: { intervalP95Ms: 17.7, cpu: Math.ceil(highest * 11) / 10 },
      });
    };
    return [
      workload,
      {
        'slowed → head': against('slowed', 'head'),
        'head → slowed': against('head', 'slowed'),
        'release → head': against('release', 'head'),
        cpuP95Ms: per((row) => row.primary),
        intervalP95Ms: per((row) => row.guards.intervalP95Ms ?? NaN),
      },
    ];
  }),
);
const report = {
  scope: 'Shared runner. Not hardware qualification.',
  system: { platform: platform(), release: release(), cpu: cpus()[0]?.model, cores: cpus().length },
  environment: [...environments].map((text): unknown => JSON.parse(text)),
  slowdownMs,
  comparisons,
};
writeFileSync(join(output, 'comparison.json'), JSON.stringify(report, null, 2) + '\n');
for (const [workload, { cpuP95Ms: _cpu, intervalP95Ms: _interval, ...verdicts }] of Object.entries(comparisons))
  for (const [pair, { status, ...rest }] of Object.entries(verdicts))
    console.log(`${workload}, ${pair}: ${status}${'reason' in rest ? ` (${rest.reason})` : ''}`);

// The verdicts depend on how busy the runner is. That the harness sees a known delay does not.
const middle = (values: readonly number[]) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? NaN;
for (const [workload, comparison] of Object.entries(comparisons)) {
  const added = middle(comparison.cpuP95Ms.slowed) - middle(comparison.cpuP95Ms.head);
  console.log(`${workload}: a ${slowdownMs} ms delay measures as ${added.toFixed(1)} ms`);
  if (comparison['head → slowed'].status === 'pass') throw new Error(`${workload}: the slowed build passed`);
}
for (const workload of ['static-hud', 'telemetry']) {
  const { slowed, head } = present(comparisons[workload], workload).cpuP95Ms;
  if (!(middle(slowed) - middle(head) > slowdownMs / 2)) throw new Error(`${workload}: the harness missed the delay`);
}
