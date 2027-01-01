import { expect, test } from '@playwright/test';
import { present } from '../../src/present.ts';

const execution = process.env.CI ? ('ci-software-rendering' as const) : ('automated-browser' as const);

test('fixed workloads export raw measurements and tear down every scene', async ({ page }, testInfo) => {
  await page.goto('http://127.0.0.1:6174/performance/');
  await page.waitForFunction(() => !!window.ludicPerformance);
  const report = await page.evaluate(
    async ({ hardwareLabel, execution }) =>
      window.ludicPerformance.run({
        suite: 'hud-v1',
        sampleFrames: 8,
        warmupFrames: 2,
        lifecycleCycles: 2,
        hardwareLabel,
        execution,
      }),
    {
      hardwareLabel: `automated:${testInfo.project.name}`,
      execution,
    },
  );
  expect(report.schemaVersion).toBe(2);
  expect(report.path).toMatchObject({
    implementation: 'typescript',
    thread: 'main',
    backend: 'webgl1',
    transport: 'direct',
    device: 'automated:' + testInfo.project.name,
    fallback: 'none',
    isolated: await page.evaluate(() => crossOriginIsolated),
  });
  expect(report.configuration.profile).toBe(false);
  expect(report.feedback).toMatchObject({ gpuCompletion: 'unavailable', presentation: 'unavailable' });
  expect(report.results.flatMap((r) => r.frames.map((f) => f.id))).toEqual([...Array(32).keys()]);
  expect(report.qualification).toBe('microbenchmark-only');
  expect(report.revision).not.toBe('unrecorded');
  expect(report.results.map((result) => result.workload)).toEqual([
    'static-hud',
    'telemetry',
    'inventory-scroll',
    'responsive-layout',
  ]);
  for (const result of report.results) {
    expect(result.profiles).toBeUndefined();
    expect(result.stages).toBe('not-collected');
    expect(result.root).toBe(0);
    expect(result.frames).toHaveLength(8);
    for (const [index, frame] of result.frames.entries()) {
      expect(frame.returnMs - frame.startMs).toBe(result.cpuFrameMs.samples[index]);
      expect(frame.textureBytes).toBeGreaterThanOrEqual(0);
      expect(frame.drawCalls).toBeGreaterThan(0);
    }
    expect(result.commits).toHaveLength(result.renderToCommitMs.samples.length);
    if (result.workload === 'inventory-scroll') expect(result.inputs.map((i) => i.beforeFrame)).toEqual([17, 23]);
    expect(result.nodes).toBeGreaterThan(result.items);
    expect(result.cpuFrameMs.samples).toHaveLength(8);
    expect(result.cpuFrameMs.summary.count).toBe(8);
    expect(result.frameIntervalMs.samples).toHaveLength(7);
    expect(result.frameIntervalMs.summary.count).toBe(7);
    expect(result.cpuFrameMs.summary.p95).toBeGreaterThanOrEqual(0);
    expect(result.maxDrawCalls).toBeGreaterThan(0);
    expect(result.maxDrawCalls).toBeLessThan(32);
    expect(result.budget.status).toBe('not-set');
    expect(result.dimensions.every((size) => size.width > 0 && size.height === 540 && size.dpr <= 2.01)).toBe(true);
  }
  expect(report.lifecycle).toHaveLength(2);
  expect(report.lifecycle.every((cycle) => cycle.remainingMirrors === 0)).toBe(true);
  expect(report.errors).toEqual([]);
  expect(report.diagnostics).toEqual([]);
  await expect(page.locator('[data-ludic-canvas]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator('#performance-download')).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#performance-download').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^ludic-canvas-performance-\d+\.json$/);
  await testInfo.attach('performance-smoke.json', {
    body: JSON.stringify(report, null, 2),
    contentType: 'application/json',
  });
});

test('a run can measure drawing in the worker, and says so', async ({ page, browserName }) => {
  await page.goto('http://127.0.0.1:6174/performance/');
  await page.waitForFunction(() => !!window.ludicPerformance);
  const report = await page.evaluate(
    (execution) =>
      window.ludicPerformance
        .run({
          ...{ suite: 'hud-v1' as const, drawing: 'worker' as const, execution },
          ...{ sampleFrames: 4, warmupFrames: 1, lifecycleCycles: 1 },
        })
        .catch((error: Error) => error.message),
    execution,
  );
  // Linux's WebKit build offers a worker no WebGL. The lab must then refuse, not measure the page instead.
  if (typeof report === 'string') {
    expect(browserName).toBe('webkit');
    expect(report).toContain('Requested worker, but');
    return;
  }
  expect(report.path).toMatchObject({ thread: 'main', backend: 'compositor', transport: 'transferred-buffers' });
  expect(report.errors).toEqual([]);
  await expect(page.locator('[data-ludic-canvas]')).toHaveCount(0);
});

test('stopping a run disposes the root and leaves no completed report', async ({ page }) => {
  await page.goto('http://127.0.0.1:6174/performance/');
  await page.locator('#performance-start').click();
  await expect(page.locator('#performance-stop')).toBeEnabled();
  await page.locator('#performance-stop').click();
  await expect(page.locator('#performance-status')).toContainText('Incomplete:');
  await expect(page.locator('[data-ludic-canvas]')).toHaveCount(0);
  await expect(page.locator('#performance-start')).toBeEnabled();
  await expect(page.locator('#performance-download')).toBeHidden();
});

test('matched collections retain raw stage profiles and bounded virtual windows', async ({ page }, testInfo) => {
  test.setTimeout(90000);
  await page.goto('http://127.0.0.1:6174/performance/');
  await page.waitForFunction(() => !!window.ludicPerformance);
  const report = await page.evaluate(
    async (execution) =>
      window.ludicPerformance.run({
        suite: 'collections-v1',
        profile: true,
        sampleFrames: 8,
        warmupFrames: 2,
        lifecycleCycles: 2,
        execution,
      }),
    execution,
  );
  expect(report.workloadVersion).toBe('collections-1');
  expect(report.results.map((result) => result.workload)).toEqual([
    'retained-400',
    'virtual-400',
    'retained-4000',
    'virtual-4000',
    'virtual-40000',
  ]);
  for (const result of report.results) {
    expect(result.offsets).toHaveLength(8);
    expect(present(result.offsets, 'offsets').every((offset) => Math.abs(offset.requested - offset.actual) < 0.1)).toBe(
      true,
    );
    expect(result.stages).toBe('collected');
    expect(result.profiles).toHaveLength(8);
    expect(
      present(result.profiles, 'profiles').every((frame) => frame.layoutPasses <= 3 && frame.scrollCommitMs >= 0),
    ).toBe(true);
    if (result.mode === 'virtual') {
      expect(result.nodes).toBeLessThan(80);
      expect(present(result.profiles, 'profiles').every((frame) => frame.mountedNodes < 80)).toBe(true);
    } else expect(result.nodes).toBe(result.items * 3 + 2);
  }
  expect(report.errors).toEqual([]);
  await expect(page.locator('[data-ludic-canvas]')).toHaveCount(0);
  await testInfo.attach('collection-smoke.json', {
    body: JSON.stringify(report, null, 2),
    contentType: 'application/json',
  });
});

test('a hidden interval invalidates a run even if visibility returns before the next frame', async ({ page }) => {
  await page.goto('http://127.0.0.1:6174/performance/');
  await page.waitForFunction(() => !!window.ludicPerformance);
  const reason = await page.evaluate(async () => {
    const run = window.ludicPerformance.run({ sampleFrames: 8 });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    Reflect.deleteProperty(document, 'visibilityState');
    return run.then(
      () => 'completed',
      (error: Error) => error.message,
    );
  });
  expect(reason).toContain('hidden');
  await expect(page.locator('#performance-status')).toContainText('Tab became hidden');
  await expect(page.locator('#performance-download')).toBeHidden();
  await expect(page.locator('[data-ludic-canvas]')).toHaveCount(0);
});
