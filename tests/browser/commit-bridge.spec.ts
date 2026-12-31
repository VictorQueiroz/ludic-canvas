import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test('three commits submit before a frame without waking a sibling', async ({ page }) => {
  await page.goto('/tests/browser/');
  const artifact = process.env.LUDIC_ENGINE_WASM;
  const report = await page.evaluate(
    async (bytes) => {
      const path = '/tests/support/commit-probe.tsx';
      const { probe } = (await import(path)) as typeof import('../support/commit-probe.tsx');
      return probe(bytes && new WebAssembly.Module(new Uint8Array(bytes)));
    },
    artifact ? Array.from(readFileSync(artifact)) : undefined,
  );
  console.log(
    'engine commit probe',
    artifact ? 'wasm' : 'writer',
    report.calls.map((c) => c.bytes),
  );
  if (artifact) {
    expect(report.reads.map((r) => r.labels)).toEqual(report.snapshots);
    expect(report.reads.map((r) => r.width)).toEqual([10, 10, undefined]);
    expect(report.reads.map((r) => r.bytes)).toEqual([88, 88, 60]);
  }
  expect(report.sibling).toBe(0);
  expect(report.snapshots).toEqual([
    ['a0', 'b0'],
    ['b1', 'a1'],
    ['b2', 'a2'],
  ]);
  expect(report.calls).toHaveLength(4); // includes explicit unmount
  expect(report.calls[1]!.ops.filter((op) => op === report.insert)).toHaveLength(1);
});

test('root Yoga adapter counts measured leaves and releases them on removal', async ({ page }) => {
  const artifact = process.env.LUDIC_ENGINE_WASM;
  test.skip(!artifact, 'Requires the optional native/engine build');
  await page.goto('/tests/browser/');
  const report = await page.evaluate(
    async ({ bytes, reference }) => {
      const path = '/tests/support/engine-layout.ts';
      const { layoutProbe } = (await import(path)) as typeof import('../support/engine-layout.ts');
      return layoutProbe(new WebAssembly.Module(new Uint8Array(bytes)), new Uint8Array(reference));
    },
    { bytes: Array.from(readFileSync(artifact!)), reference: Array.from(readFileSync('assets/layout.wasm')) },
  );
  console.log('engine Yoga CPU call probe', report);
  expect(report).toMatchObject({ nodes: 34, measured: 35, released: 34 });
});

test('sparse geometry matches forced full Yoga through identity reuse', async ({ page }) => {
  const artifact = process.env.LUDIC_ENGINE_WASM;
  test.skip(!artifact, 'Requires the optional native/engine build');
  await page.goto('/tests/browser/');
  const trace = await page.evaluate(
    async (bytes) => {
      const path = '/native/engine/geometry-probe.ts';
      const { geometryProbe } = (await import(path)) as typeof import('../../native/engine/geometry-probe.ts');
      return geometryProbe(new WebAssembly.Module(new Uint8Array(bytes)));
    },
    Array.from(readFileSync(artifact!)),
  );
  console.log('geometry trace', trace);
  expect(trace.map((s) => s.changed)).toEqual([513, 0, 0, 1, 1, 1, 1, 1, 2]);
  expect(trace.map((s) => s.passes)).toEqual([1, 1, 1, 2, 3, 4, 5, 6, 7]);
});

test('keyed windows settle without a second frame on the root mirror', async ({ page }) => {
  const artifact = process.env.LUDIC_ENGINE_WASM;
  await page.goto('/tests/browser/');
  const { trace, batches } = await page.evaluate(
    async ({ bytes, yoga }) => {
      const path = '/tests/support/window-probe.tsx';
      const { windowProbe } = (await import(path)) as typeof import('../support/window-probe.tsx');
      return windowProbe(new Uint8Array(yoga), bytes && new WebAssembly.Module(new Uint8Array(bytes)));
    },
    {
      bytes: artifact ? Array.from(readFileSync(artifact)) : undefined,
      yoga: Array.from(readFileSync('assets/layout.wasm')),
    },
  );
  console.log(
    'settlement',
    trace.map((step) => [step.offset, step.passes, step.rows]),
    batches,
  );
  expect(trace[1]?.visible).toContain('item 1500');
  expect(trace[2]?.focus).toBe('item 1500');
  expect(trace[2]?.offset).toBe(trace[1]!.offset + 20);
  expect(trace[3]?.offset).toBe(400);
  expect(trace[3]?.visible).toContain('item 20');
  expect(trace[4]?.offset).toBe(0);
  expect(trace[5]?.visible).toEqual([]);
  expect(trace.every((step) => step.passes <= 3)).toBe(true);
});

test('interrupted springs report only ordered lifecycle events', async ({ page }) => {
  const artifact = process.env.LUDIC_ENGINE_WASM;
  test.skip(!artifact, 'Requires the optional native/engine build');
  await page.goto('/tests/browser/');
  const result = await page.evaluate(
    async (bytes) => {
      const path = '/native/engine/channel-probe.ts';
      const { channelProbe } = (await import(path)) as typeof import('../../native/engine/channel-probe.ts');
      return channelProbe(new WebAssembly.Module(new Uint8Array(bytes)));
    },
    Array.from(readFileSync(artifact!)),
  );
  expect(result.events.map((e) => e.phase)).toEqual(['started', 'interrupted', 'started', 'completed']);
  expect(result.bytes).toBe(148);
});
