import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { isRuns, pairedHud, type Run } from '../tools/qualification/paired-hud.ts';
import { present } from '../src/present.ts';
import { expectShape } from '../tools/lib/json.ts';
import { nth } from './support/narrow.ts';

it('replays raw HUD samples and distinguishes seeded regression, gain, fallback and noise', () => {
  const recorded: unknown = JSON.parse(
    readFileSync('docs/public/performance/hud-680m-chrome-2026-12-30/run-1.json', 'utf8'),
  );
  const conditions = { isolation: false, backend: 'webgl1', refreshHz: 60 };
  const acquired = [{ ...conditions, block: 0, requested: 'ts-main', actual: 'ts-main', report: recorded }];
  const { report: source } = nth(expectShape(acquired, isRuns, 'HUD acquisition'), 0);
  const target = 'a'.repeat(40);
  const rows: Run[] = [];
  for (let i = 0; i < 5; i++)
    for (const cell of ['ts-main', 'wasm-main'] as const) {
      const report = structuredClone(source);
      if (cell === 'wasm-main') {
        report.revision = target;
        report.path.implementation = 'wasm';
        for (const result of report.results) result.cpuFrameMs.samples = result.cpuFrameMs.samples.map((n) => n * 0.75);
      }
      rows.push({
        report,
        requested: cell,
        actual: cell,
        block: i,
        ...conditions,
      });
    }
  const run = () =>
    present(pairedHud(rows, 'ts-main', 'wasm-main', source.revision, target)['static-hud'], 'static-hud');
  expect(run()).toMatchObject({ status: 'pass', profile: false });
  const candidate = nth(rows, 1).report;
  const dimensions = nth(candidate.results, 0).dimensions;
  const last = nth(dimensions, 119);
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
  nth(rows, 1).actual = 'ts-main';
  candidate.path.implementation = 'typescript';
  candidate.path.fallback = 'unsupported';
  expect(run()).toMatchObject({ status: 'inconclusive', profile: false });
  nth(rows, 1).actual = 'wasm-main';
  candidate.path.implementation = 'wasm';
  candidate.path.fallback = 'none';
  for (const row of rows) if (row.actual === 'wasm-main') nth(row.report.results, 0).cpuFrameMs.samples.fill(6);
  expect(run()).toMatchObject({ status: 'regression', profile: true });
  nth(nth(rows, 0).report.results, 0).cpuFrameMs.samples.fill(7);
  expect(run()).toMatchObject({ status: 'inconclusive', profile: false });
  nth(rows, 3).report.configuration.profile = true;
  expect(run).toThrow('Ineligible');
});
