import { deepStrictEqual, match, strictEqual } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { array, expectShape, get, number, object, parseJson, string } from '../lib/json.ts';

export function checkDifferential(engine: string) {
  const args = ['tools/engine/differential.ts', engine];
  execFileSync(process.execPath, args, { stdio: 'inherit' });
  const baseline = parseJson(readFileSync('build/differential/report.json', 'utf8'));
  const expected = expectShape(
    get(baseline, 'actual'),
    object({
      changed: array(number),
      passes: array(number),
      bytes: number,
      events: array(string),
      close: array(number),
    }),
    'engine output',
  );
  deepStrictEqual(expected.close, [0, 1]);
  const dir = 'build/differential/seeded';
  rmSync(dir + '/failure.txt', { force: true });
  const seeded = spawnSync(process.execPath, [...args, '--inject-mismatch'], { encoding: 'utf8' });
  strictEqual(seeded.status, 1, seeded.error?.message ?? seeded.stderr);
  const json = readFileSync(dir + '/report.json', 'utf8');
  const report = parseJson(json);
  strictEqual(get(report, 'revision'), execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
  const bytes = readFileSync(engine);
  strictEqual(get(report, 'sha256'), createHash('sha256').update(bytes).digest('hex'));
  deepStrictEqual(readFileSync(dir + '/engine.wasm'), bytes);
  strictEqual(get(report, 'replay'), 'node tools/engine/differential.ts ' + dir + '/engine.wasm --inject-mismatch');
  deepStrictEqual(get(report, 'expected'), expected);
  strictEqual(expected.changed[1], 0);
  const changed = expected.changed.slice();
  changed[1] = 1;
  deepStrictEqual(get(report, 'actual'), { ...expected, changed });
  match(expectShape(get(report, 'input'), string, 'fixture input'), /512.*spring.*close/);
  const failure = readFileSync(dir + '/failure.txt', 'utf8');
  match(failure, /AssertionError/);
  strictEqual(failure.endsWith(json), true);
}
