// Offline acquisition archive, not a bridge or a baseline updater.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { expectShape, parseJson } from '../lib/json.ts';
import { isRuns, pairedHud } from './paired-hud.ts';
import type { Cell } from './contrast.ts';
const [input, out, base, head, a, b] = process.argv.slice(2);
const cell = (value: string | undefined): value is Cell => !!value && /^(ts|wasm)-(main|worker)$/.test(value);
if (!input || !out || !base || !head || !cell(a) || !cell(b))
  throw new Error(
    'Usage: node tools/qualification/check-hud.ts runs.json NEW_DIR CONTROL_SHA HEAD_SHA CONTROL_CELL HEAD_CELL',
  );
const raw = readFileSync(input);
mkdirSync(out);
writeFileSync(join(out, 'runs.json'), raw);
const results = pairedHud(expectShape(parseJson(raw.toString()), isRuns, `HUD runs in ${input}`), a, b, base, head);
const report = {
  scope: 'CPU and interval only, not rollout approval',
  sha256: createHash('sha256').update(raw).digest('hex'),
  base,
  head,
  a,
  b,
  results,
  replay: ['node', 'tools/qualification/check-hud.ts', join(out, 'runs.json'), 'NEW_DIR', base, head, a, b],
};
writeFileSync(join(out, 'comparison.json'), JSON.stringify(report, null, 2) + '\n');
console.log(report);
const statuses = Object.values(results).map((r) => r.status);
if (statuses.includes('regression')) process.exitCode = 1;
else if (statuses.includes('inconclusive')) process.exitCode = 2;
