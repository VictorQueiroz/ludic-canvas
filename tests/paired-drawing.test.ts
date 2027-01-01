import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const evidence = join(root, 'docs/public/performance/paired-hud-m3-chrome-2027-01-01/attempt-2');

/** Analyzes a copy of the recorded blocks, in which every `from` of the files that match is a `to`. */
async function analyze(files: RegExp, from: string, to: string) {
  const directory = await mkdtemp(join(tmpdir(), 'paired-drawing-'));
  onTestFinished(() => rm(directory, { recursive: true }));
  await cp(evidence, directory, { recursive: true });
  for (let block = 1; block <= 5; block++)
    for (const name of [`block-${block}-webgl2.json`, `block-${block}-worker.json`]) {
      if (!files.test(name)) continue;
      const before = await readFile(join(directory, name), 'utf8');
      const after = before.replaceAll(from, to);
      expect(after).not.toBe(before);
      await writeFile(join(directory, name), after);
      await writeFile(
        join(directory, `${name}.sha256`),
        `${createHash('sha256').update(after).digest('hex')}  ${name}\n`,
      );
    }
  const script = join(root, 'tools/qualification/paired-drawing.ts');
  return (await promisify(execFile)(process.execPath, [script, directory])).stdout;
}

test('reads the recorded blocks, which missed the cadence', async () => {
  const said = await analyze(/^$/, '', '');
  expect(said.match(/control missed cadence/g)).toHaveLength(4);
});

test.each([
  ['a profiled run', /webgl2/, '"profile": false', '"profile": true', 'diagnostic or fallback'],
  ['another canvas size limit', /worker/, '"maxDpr": 2', '"maxDpr": 1', 'unmatched settings'],
])('%s gives no result', async (_, files, from, to, reason) => {
  const said = await analyze(files, from, to);
  expect(said.match(/"status":"inconclusive"/g)).toHaveLength(4);
  expect(said.split(reason)).toHaveLength(5);
});

test.each([
  ['another warmup', /worker/, '"warmupFrames": 20', '"warmupFrames": 5', /COMPARISONS/],
  ['another order within a block', /block-1-worker/, '"order": "forward"', '"order": "reverse"', /two orders/],
])('refuses %s', async (_, files, from, to, reason) => {
  await expect(analyze(files, from, to)).rejects.toThrow(reason);
});
