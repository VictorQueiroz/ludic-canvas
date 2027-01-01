/// <reference types="node" />
// Run in a separate process so each revision owns its actual compiled module.
import { deepStrictEqual } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { geometryProbe } from '../../native/engine/geometry-probe.ts';
import { channelProbe } from '../../native/engine/channel-probe.ts';
import { openEngine } from '../../native/engine/adapter.ts';
import { threadInstance } from '../../native/engine/instance.ts';
import { hasEngineExports } from '../../src/runtime/engine/exports.ts';

const seed = process.argv.includes('--inject-mismatch');
const out = seed ? 'build/differential/seeded' : 'build/differential';
mkdirSync(out, { recursive: true });
rmSync(out + '/failure.txt', { force: true });
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const expected = {
  changed: [513, 0, 0, 1, 1, 1, 1, 1, 2],
  passes: [1, 1, 1, 2, 3, 4, 5, 6, 7],
  events: ['started', 'interrupted', 'started', 'completed'],
  bytes: 148,
  close: [0, 1],
};
const actual: Partial<typeof expected> = {};
const [, , engineFile] = process.argv;
if (!engineFile) throw new Error('Usage: differential.ts <engine.wasm> [--inject-mismatch]');
const report = {
  revision,
  fixture: 'engine-v1',
  input:
    'ABI 1; reject ABI 2. Compare delta and full geometry at 400x300 scale 2 after each step: ' +
    'insert 512 absolute root views (id 1..512, top=id*10, size 100x10); no edits; opacity(1)=0.7; ' +
    'width(2)=80; move 2 under 1; remove 2; recreate 2 under 1 as text "new" measured 23x8; height(2)=11; remove 1. ' +
    'View 1 translateX: snap 0, spring to 100 at 0ms, tick 1..40ms, spring to -25 at 41ms, tick twice at 5000ms. ' +
    'Open a probe root and close the same handle twice.' +
    (seed ? ' Set changed[1] to 1.' : ''),
  mode: 'wasm-single-thread',
  node: process.version,
  platform: process.platform,
  retries: 0,
  skips: [],
  sha256: '',
  expected,
  actual,
  replay: 'node tools/engine/differential.ts ' + out + '/engine.wasm' + (seed ? ' --inject-mismatch' : ''),
};
const serialize = () => JSON.stringify(report, null, 2) + '\n';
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
  const { exports } = threadInstance(module);
  if (hasEngineExports(exports, 'lc_open', 'lc_close') === false) throw new Error('Missing root API');
  const root = exports.lc_open(1, 1);
  actual.close = [exports.lc_close(root), exports.lc_close(root)];
  if (seed) actual.changed[1] = 1;
  deepStrictEqual(actual, expected);
} catch (error) {
  writeFileSync(out + '/failure.txt', String(error) + '\n' + serialize());
  throw error;
} finally {
  writeFileSync(out + '/report.json', serialize());
}
