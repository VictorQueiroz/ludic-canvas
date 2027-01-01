// Compares drawing on the page with drawing in the compositor's worker, from one paired acquisition:
// node tools/qualification/paired-drawing.ts DIRECTORY 60|120
// The number is the refresh rate of the display, which the reports cannot know.
// It uses the rules in docs/COMPARISONS.md for a device without limits of its own.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { array, boolean, number, object, string, unknown } from '../lib/json.ts';
import { compare, type Observation } from './contrast.ts';

const isMetric = object({ samples: array(number) });
const isReport = object({
  path: object({ backend: string, device: string, isolated: unknown }),
  revision: string,
  suite: string,
  workloadVersion: string,
  environment: unknown,
  configuration: object({
    sampleFrames: number,
    warmupFrames: number,
    lifecycleCycles: number,
    profile: boolean,
    order: string,
  }),
  errors: array(unknown),
  results: array(object({ workload: string, dimensions: unknown, cpuFrameMs: isMetric, frameIntervalMs: isMetric })),
});
const blocks = 5;
/** The cell names of `compare`. React, layout and painting stay on the page in both. */
const cells = { webgl2: 'ts-main', worker: 'ts-worker' } as const;
const backends = { webgl2: 'webgl2', worker: 'compositor' } as const;

function p95(samples: readonly number[]) {
  return [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1] ?? NaN;
}
function read(directory: string, name: string) {
  const bytes = readFileSync(join(directory, name));
  const recorded = readFileSync(join(directory, `${name}.sha256`), 'utf8').split(/\s/)[0];
  if (createHash('sha256').update(bytes).digest('hex') !== recorded)
    throw new Error(`${name} does not match its checksum`);
  const report: unknown = JSON.parse(bytes.toString());
  if (!isReport(report)) throw new Error(`${name} is not a report`);
  return report;
}

const directory = process.argv[2];
if (!directory) throw new Error('Name the directory of a paired acquisition');
/** The longest p95 between frames in docs/COMPARISONS.md, by refresh rate. */
const intervals = new Map([
  ['60', 17.7],
  ['120', 9.4],
]);
const intervalP95Ms = intervals.get(process.argv[3] ?? '');
if (intervalP95Ms === undefined) throw new Error('Give the refresh rate of the display: 60 or 120');
const rows = new Map<string, Observation[]>();
let revision: string | undefined;
for (let block = 0; block < blocks; block++) {
  let blockOrder: string | undefined;
  for (const drawing of ['webgl2', 'worker'] as const) {
    const report = read(directory, `block-${block + 1}-${drawing}.json`);
    revision ??= report.revision;
    if (report.path.backend !== backends[drawing] || report.revision !== revision || report.errors.length)
      throw new Error(`Block ${block + 1} did not measure what it names`);
    const { order, profile, ...settings } = report.configuration;
    // The order of workloads alternates between blocks. Both ways of a block have the same.
    blockOrder ??= order;
    if (order !== blockOrder) throw new Error(`Block ${block + 1} has two orders of workloads`);
    if (settings.sampleFrames !== 120 || settings.warmupFrames !== 20 || settings.lifecycleCycles !== 5)
      throw new Error(`Block ${block + 1} was not measured as docs/COMPARISONS.md asks`);
    for (const { workload, dimensions, cpuFrameMs, frameIntervalMs } of report.results) {
      const { environment, suite, workloadVersion } = report;
      const configuration = JSON.stringify({ environment, suite, workloadVersion, dimensions, settings });
      const cpuP95Ms = p95(cpuFrameMs.samples);
      const row = {
        ...{ block, cell: cells[drawing], configuration, fallback: false, profile, primary: cpuP95Ms },
        guards: { cpuP95Ms, intervalP95Ms: p95(frameIntervalMs.samples) },
      };
      rows.set(workload, [...(rows.get(workload) ?? []), row]);
    }
  }
}
console.log(`Revision ${revision}`);
for (const [workload, list] of rows) {
  const of = (cell: Observation['cell'], value: (row: Observation) => number) =>
    list.filter((row) => row.cell === cell).map(value);
  const cpu = of('ts-main', (row) => row.primary);
  // Limits for a device that has none: 110% of its highest control, rounded up to 0.1 ms.
  const ceiling = Math.ceil(Math.max(...cpu) * 11) / 10;
  const verdict = compare(list, 'ts-main', 'ts-worker', {
    ...{ blocks, required: 4, gain: 0.1, maxSpread: 0.15 },
    ceilings: { intervalP95Ms, cpuP95Ms: ceiling },
  });
  const show = (values: readonly number[]) => values.map((value) => value.toFixed(2)).join(' ');
  console.log(`\n${workload}: ${JSON.stringify(verdict)}`);
  for (const cell of ['ts-main', 'ts-worker'] as const) {
    console.log(
      `  ${cell === 'ts-main' ? 'page  ' : 'worker'} CPU p95 ms:      ${show(of(cell, (row) => row.primary))}`,
    );
    console.log(`         interval p95 ms: ${show(of(cell, (row) => row.guards.intervalP95Ms ?? NaN))}`);
  }
}
