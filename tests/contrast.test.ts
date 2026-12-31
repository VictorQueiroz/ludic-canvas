import { expect, it } from 'vitest';
import { compare, type Observation } from '../tools/qualification/contrast.ts';
import { nth } from './support/narrow.ts';

// Synthetic values exercise the classifier, not a qualification budget.
const policy = {
  blocks: 5,
  required: 4,
  gain: 0.1,
  maxSpread: 0.15,
  ceilings: { intervalP95Ms: 18, cpuMs: 10, bytes: 200 },
};
function fixture() {
  return Array.from(
    { length: 5 },
    (_, block) =>
      [
        {
          block,
          cell: 'ts-main',
          configuration: 'fixture',
          profile: false,
          fallback: false,
          primary: 10,
          guards: { intervalP95Ms: 16, cpuMs: 9, bytes: 100 },
        },
        {
          block,
          cell: 'wasm-main',
          configuration: 'fixture',
          profile: false,
          fallback: false,
          primary: 8,
          guards: { intervalP95Ms: 16, cpuMs: 8, bytes: 120 },
        },
      ] as Observation[],
  ).flat();
}
const classify = (rows: Observation[]) => compare(rows, 'ts-main', 'wasm-main', policy);
it('pairs by block and keeps passing runs unprofiled', () => {
  const rows = fixture();
  nth(rows, 1).primary = 11;
  expect(classify(rows.reverse())).toEqual({ status: 'pass', profile: false, medianGain: 0.2 });
});
it('requests diagnosis only for consistent breaches of the same limit', () => {
  const rows = fixture();
  for (const row of rows)
    if (row.cell === 'wasm-main' && row.block < 4) row.guards = { intervalP95Ms: 16, cpuMs: 11, bytes: 120 };
  expect(classify(rows)).toEqual({ status: 'regression', profile: true, failures: ['cpuMs'] });
  nth(rows, 1).guards = { intervalP95Ms: 16, cpuMs: 9, bytes: 201 };
  expect(classify(rows)).toMatchObject({ status: 'inconclusive', profile: false });
});
it.each([
  { primary: 20 },
  { primary: NaN },
  { primary: 0 },
  { profile: true },
  { fallback: true },
  { configuration: 'other' },
  { block: 1 },
  { block: 10 },
  { guards: { intervalP95Ms: 16, cpuMs: 8 } },
])('does not qualify noisy, missing or unmatched observations: %o', (change) => {
  const rows = fixture();
  Object.assign(nth(rows, 0), change);
  expect(classify(rows)).toMatchObject({ status: 'inconclusive', profile: false });
});
it('does not conflate worker effects with runtime effects', () => {
  expect(() => compare(fixture(), 'ts-main', 'wasm-worker', policy)).toThrow(/one factor/);
  expect(compare(fixture(), 'ts-main', 'ts-worker', policy)).toMatchObject({ status: 'inconclusive', profile: false });
});
it('rejects a control missing cadence even if the candidate passes', () => {
  const rows = fixture();
  nth(rows, 0).guards = { ...nth(rows, 0).guards, intervalP95Ms: 20 };
  expect(classify(rows)).toMatchObject({ status: 'inconclusive', profile: false });
});
it('includes the exact decimal gain boundary but not a smaller gain', () => {
  const rows = fixture();
  for (const row of rows) row.primary = row.cell === 'ts-main' ? 1 : 0.9;
  expect(classify(rows).status).toBe('pass');
  for (const row of rows) if (row.cell !== 'ts-main') row.primary = 0.90001;
  expect(classify(rows).status).toBe('inconclusive');
});
