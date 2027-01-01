import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const evidence = join(root, 'docs/public/performance/paired-hud-m3-chrome-2027-01-01/attempt-2');

const script = join(root, 'tools/qualification/paired-drawing.ts');
const run = async (...args: string[]) => (await promisify(execFile)(process.execPath, [script, ...args])).stdout;

/** Analyzes a copy of the recorded blocks, with a change to the files that match. */
async function analyze(files: RegExp, change: (report: string) => string, refresh = '60') {
  const directory = await mkdtemp(join(tmpdir(), 'paired-drawing-'));
  onTestFinished(() => rm(directory, { recursive: true }));
  await cp(evidence, directory, { recursive: true });
  for (let block = 1; block <= 5; block++)
    for (const name of [`block-${block}-webgl2.json`, `block-${block}-worker.json`]) {
      if (!files.test(name)) continue;
      const before = await readFile(join(directory, name), 'utf8');
      const after = change(before);
      expect(after).not.toBe(before);
      await writeFile(join(directory, name), after);
      await writeFile(
        join(directory, `${name}.sha256`),
        `${createHash('sha256').update(after).digest('hex')}  ${name}\n`,
      );
    }
  return run(directory, refresh);
}

test('reads the recorded blocks, which missed the cadence', async () => {
  const said = await run(evidence, '60');
  expect(said.match(/control missed cadence/g)).toHaveLength(4);
});

test.each([
  ['a profiled run', /webgl2/, '"profile": false', '"profile": true', 'diagnostic or fallback'],
  ['another isolation', /worker/, '"isolated": false', '"isolated": true', 'unmatched settings'],
  ['another library', /worker/, '"libraryVersion": "0.18.0"', '"libraryVersion": "0.18.1"', 'unmatched settings'],
  ['another canvas size limit', /worker/, '"maxDpr": 2', '"maxDpr": 1', 'unmatched settings'],
])('%s gives no result', async (_, files, from, to, reason) => {
  const said = await analyze(files, (report) => report.replaceAll(from, to));
  expect(said.match(/"status":"inconclusive"/g)).toHaveLength(4);
  expect(said.split(reason)).toHaveLength(5);
});

test.each([
  ['another warmup', /worker/, '"warmupFrames": 20', '"warmupFrames": 5', /COMPARISONS/],
  ['a fallback', /worker/, '"fallback": "none"', '"fallback": "webgl2"', /did not measure/],
  ['another device', /worker/, '"device": "MacBook', '"device": "Other', /did not measure/],
  ['a trace', /webgl2/, '"tracing": false', '"tracing": true', /a trace/],
  ['a diagnostic', /webgl2/, '"diagnostics": []', '"diagnostics": ["font"]', /diagnostics/],
  ['a leak', /worker/, '"remainingMirrors": 0', '"remainingMirrors": 1', /left something/],
  ['a missing workload', /worker/, '"workload": "telemetry"', '"workload": "static-hud"', /every workload/],
  ['another order within a block', /block-1-worker/, '"order": "forward"', '"order": "reverse"', /two orders/],
])('refuses %s', async (_, files, from, to, reason) => {
  await expect(analyze(files, (report) => report.replaceAll(from, to))).rejects.toThrow(reason);
});

test('takes the limit for frames from the refresh rate of the display', async () => {
  // Every frame of this copy comes at a steady 60 Hz.
  const steadily = Array(119).fill(16.67).join();
  const steady = (refresh: string) =>
    analyze(/json/, (report) => report.replace(/("frameIntervalMs": \{[^[]*\[)[^\]]*\]/g, `$1 ${steadily}]`), refresh);
  expect(await steady('60')).not.toContain('control missed cadence');
  expect((await steady('120')).match(/control missed cadence/g)).toHaveLength(4);
  await expect(run(evidence, '90')).rejects.toThrow(/60 or 120/);
  await expect(run(evidence)).rejects.toThrow(/60 or 120/);
});

test('refuses a report with too few samples', async () => {
  const change = (report: string) => report.replace(/("cpuFrameMs": \{[^[]*\[)[^\]]*\]/, '$1 1, 2]');
  await expect(analyze(/worker/, change)).rejects.toThrow(/120 samples/);
});
