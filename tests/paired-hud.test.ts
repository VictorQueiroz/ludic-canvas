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
        report.path.implementation = 'wasm';
        for (const result of report.results)
          result.cpuFrameMs.samples = result.cpuFrameMs.samples.map((n: number) => n * 0.75);
      }
      rows.push({
        report,
        requested: cell,
        actual: cell,
        block: i,
        isolation: false,
        backend: 'webgl1',
        refreshHz: 60,
      });
    }
  const run = () => pairedHud(rows, 'ts-main', 'wasm-main', source.revision, target)['static-hud']!;
  expect(run()).toMatchObject({ status: 'pass', profile: false });
  const candidate = rows[1]!.report;
  const dimensions = candidate.results[0]!.dimensions;
  const last = dimensions[119]!;
  dimensions[119] = { width: 100, height: 100, dpr: 1 };
  expect(run).toThrow('dimensions');
  dimensions[119] = last;
  for (const patch of [
    { fallback: 'unsupported' },
    { implementation: 'typescript' },
    { thread: 'worker' },
    { backend: 'webgl2' },
    { isolated: true },
  ]) {
    const original = candidate.path;
    candidate.path = { ...original, ...patch };
    expect(run).toThrow('execution');
    candidate.path = original;
  }
  rows[1]!.actual = 'ts-main';
  candidate.path.implementation = 'typescript';
  candidate.path.fallback = 'unsupported';
  expect(run()).toMatchObject({ status: 'inconclusive', profile: false });
  rows[1]!.actual = 'wasm-main';
  candidate.path.implementation = 'wasm';
  candidate.path.fallback = 'none';
  for (const row of rows) if (row.actual === 'wasm-main') row.report.results[0]!.cpuFrameMs.samples.fill(6);
  expect(run()).toMatchObject({ status: 'regression', profile: true });
  rows[0]!.report.results[0]!.cpuFrameMs.samples.fill(7);
  expect(run()).toMatchObject({ status: 'inconclusive', profile: false });
  rows[3]!.report.configuration.profile = true;
  expect(run).toThrow('Ineligible');
});
