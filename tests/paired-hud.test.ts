import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { pairedHud, type Run } from '../tools/qualification/paired-hud.ts';

it('replays raw HUD samples and distinguishes seeded regression, gain, fallback and noise', () => {
  const source = JSON.parse(readFileSync('docs/public/performance/hud-680m-chrome-2026-12-30/run-1.json', 'utf8'));
  const target = 'a'.repeat(40);
  const rows: Run[] = [];
  for (let i = 0; i < 5; i++)
    for (const cell of ['ts-main', 'wasm-main'] as const) {
      const report = structuredClone(source);
      if (cell === 'wasm-main') {
        report.revision = target;
        for (const result of report.results)
          result.cpuFrameMs.samples = result.cpuFrameMs.samples.map((n: number) => n * 0.75);
      }
      rows.push({ report, requested: cell, actual: cell, block: i, isolation: false, backend: 'webgl', refreshHz: 60 });
    }
  const run = () => pairedHud(rows, 'ts-main', 'wasm-main', source.revision, target)['static-hud']!;
  expect(run()).toMatchObject({ status: 'pass', profile: false });
  rows[1]!.actual = 'ts-main';
  expect(run()).toMatchObject({ status: 'inconclusive', profile: false });
  rows[1]!.actual = 'wasm-main';
  for (const row of rows) if (row.actual === 'wasm-main') row.report.results[0]!.cpuFrameMs.samples.fill(6);
  expect(run()).toMatchObject({ status: 'regression', profile: true });
  rows[0]!.report.results[0]!.cpuFrameMs.samples.fill(7);
  expect(run()).toMatchObject({ status: 'inconclusive', profile: false });
  rows[3]!.report.configuration.profile = true;
  expect(run).toThrow('Ineligible');
});
