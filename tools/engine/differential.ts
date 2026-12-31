/// <reference types="node" />
// Run in a separate process so each revision owns its actual compiled module.
import { deepStrictEqual } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { geometryProbe } from '../../native/engine/geometry-probe.ts';
import { channelProbe } from '../../native/engine/channel-probe.ts';
import { openEngine } from '../../native/engine/adapter.ts';

const seed = process.argv.includes('--inject-mismatch');
const out = 'build/differential';
mkdirSync(out, { recursive: true });
rmSync(out + '/failure.txt', { force: true });
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const expected = {
  changed: [513, 0, 0, 1, 1, 1, 1, 1, 2],
  passes: [1, 1, 1, 2, 3, 4, 5, 6, 7],
  events: ['started', 'interrupted', 'started', 'completed'],
  bytes: 148,
};
const actual: Partial<typeof expected> = {};
const [, , engineFile] = process.argv;
if (!engineFile) throw new Error('Usage: differential.ts <engine.wasm> [--inject-mismatch]');
const report = {
  revision,
  fixture: 'engine-v1',
  mode: 'wasm-single-thread',
  node: process.version,
  platform: process.platform,
  retries: 0,
  skips: [],
  sha256: '',
  expected,
  actual,
  replay: 'node tools/engine/differential.ts build/differential/engine.wasm' + (seed ? ' --inject-mismatch' : ''),
};
try {
  const bytes = readFileSync(engineFile);
  report.sha256 = createHash('sha256').update(bytes).digest('hex');
  writeFileSync(out + '/engine.wasm', bytes);
  const module = new WebAssembly.Module(bytes);
  deepStrictEqual(WebAssembly.Module.imports(module), []);
  deepStrictEqual(
    WebAssembly.Module.exports(module).some((e) => e.name === 'contract'),
    false,
  );
  deepStrictEqual(openEngine(module, 2), undefined);
  const geometry = geometryProbe(module);
  actual.changed = geometry.map((row) => row.changed);
  actual.passes = geometry.map((row) => row.passes);
  const motion = await channelProbe(module);
  actual.bytes = motion.bytes;
  actual.events = motion.events.map((e) => e.phase);
  if (seed) actual.changed[1] = 1;
  deepStrictEqual(actual, expected);
} catch (error) {
  writeFileSync(out + '/failure.txt', String(error));
  throw error;
} finally {
  writeFileSync(out + '/report.json', JSON.stringify(report, null, 2) + '\n');
}
