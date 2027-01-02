import { isDeepStrictEqual } from 'node:util';
import { array, boolean, number, object, oneOf, string, unknown, type Checked } from '../lib/json.ts';
import { compare, type Cell, type Observation } from './contrast.ts';

// #104: specific to the measured 60 Hz 680M profile. No extrapolation
// to emulation or other devices. This gate classifies CPU and cadence only.
const limits = { 'static-hud': 3.7, telemetry: 2.4, 'inventory-scroll': 10.3, 'responsive-layout': 3.9 };
const cells = ['ts-main', 'ts-worker', 'wasm-main', 'wasm-worker'] as const;
const samples = object({ samples: array(number) });
const isHud = object({
  schemaVersion: number,
  path: object({
    implementation: string,
    thread: string,
    backend: string,
    isolated: boolean,
    device: string,
    fallback: string,
  }),
  suite: string,
  workloadVersion: string,
  revision: string,
  distribution: string,
  environment: object({
    gpu: string,
    userAgent: string,
    hardwareLabel: string,
    devicePixelRatio: number,
    viewport: object({ width: number, height: number }),
  }),
  configuration: object({
    profile: boolean,
    order: string,
    warmupFrames: number,
    sampleFrames: number,
    lifecycleCycles: number,
  }),
  acquisition: object({ tracing: boolean }),
  errors: array(unknown),
  diagnostics: array(unknown),
  lifecycle: array(object({ remainingMirrors: number })),
  results: array(
    object({
      dimensions: array(object({ width: number, height: number, dpr: number })),
      workload: string,
      cpuFrameMs: samples,
      frameIntervalMs: samples,
    }),
  ),
});
type Hud = Checked<typeof isHud>;
const isRun = object({
  block: number,
  requested: oneOf(cells),
  actual: oneOf(cells),
  isolation: boolean,
  backend: string,
  refreshHz: number,
  report: isHud,
});
export type Run = Checked<typeof isRun>;
/** Checks acquired files; `pairedHud` then decides whether each run is eligible. */
export const isRuns = array(isRun);
export function p95(values: number[], length: number) {
  if (values.length !== length || !values.every((v) => Number.isFinite(v) && v >= 0))
    throw new Error('Invalid raw samples');
  const value = [...values].sort((a, b) => a - b)[Math.ceil(length * 0.95) - 1];
  if (value === undefined) throw new Error('Invalid raw samples');
  return value;
}
export function pairedHud(runs: Run[], control: Cell, candidate: Cell, reference: string, revision: string) {
  const match = runs.filter((r) => r.requested === control || r.requested === candidate);
  if (!match.length || ![reference, revision].every((r) => /^[a-f0-9]{40}$/.test(r)))
    throw new Error('Missing pinned comparison');
  let settings: unknown;
  const dimensions = new Map<string, Hud['results'][number]['dimensions']>();
  const rows = new Map<string, Observation[]>(Object.keys(limits).map((k) => [k, []]));
  for (const run of match) {
    const r = run.report;
    const { order, ...config } = r.configuration;
    const environment = r.environment;
    const path = r.path;
    const [runtime, thread] = run.actual.split('-');
    if (
      r.schemaVersion !== 2 ||
      !path ||
      path.implementation !== (runtime === 'ts' ? 'typescript' : 'wasm') ||
      path.thread !== thread ||
      path.backend !== run.backend ||
      path.isolated !== run.isolation ||
      path.device !== environment.hardwareLabel ||
      !path.fallback ||
      (run.requested === run.actual && path.fallback !== 'none')
    )
      throw new Error('Inconsistent execution path');
    if (
      r.revision !== (run.requested === control ? reference : revision) ||
      r.suite !== 'hud-v1' ||
      r.workloadVersion !== '1' ||
      config.profile !== false ||
      r.acquisition.tracing !== false ||
      config.sampleFrames !== 120 ||
      config.warmupFrames !== 20 ||
      config.lifecycleCycles !== 5 ||
      r.errors.length ||
      r.diagnostics.length ||
      r.lifecycle.length !== 5 ||
      r.lifecycle.some((l) => l.remainingMirrors !== 0) ||
      !environment.hardwareLabel ||
      !environment.userAgent ||
      !environment.viewport?.width ||
      !environment.viewport.height ||
      !environment.devicePixelRatio ||
      !environment.gpu.includes('Radeon 680M') ||
      run.refreshHz !== 60 ||
      typeof run.isolation !== 'boolean' ||
      !run.backend ||
      !['forward', 'reverse'].includes(order) ||
      !Number.isInteger(run.block) ||
      run.block < 0 ||
      run.block >= 5
    )
      throw new Error('Ineligible observation');
    const key = { config, environment, distribution: r.distribution, backend: run.backend, isolation: run.isolation };
    settings ??= key;
    if (!isDeepStrictEqual(settings, key)) throw new Error('Mismatched settings');
    if (r.results.length !== rows.size || new Set(r.results.map((x) => x.workload)).size !== rows.size)
      throw new Error('Incomplete workload');
    for (const result of r.results) {
      const list = rows.get(result.workload);
      if (!list) throw new Error('Unknown workload');
      const frames = result.dimensions;
      const expected = dimensions.get(result.workload);
      if (
        !Array.isArray(frames) ||
        frames.length !== config.sampleFrames ||
        frames.some(({ width, height, dpr }) => ![width, height, dpr].every((v) => Number.isFinite(v) && v > 0)) ||
        (expected && !isDeepStrictEqual(expected, frames))
      )
        throw new Error('Invalid or mismatched frame dimensions');
      dimensions.set(result.workload, frames);
      const cpu = p95(result.cpuFrameMs.samples, 120);
      list.push({
        cell: run.requested,
        block: run.block,
        configuration: result.workload,
        profile: false,
        fallback: run.actual !== run.requested,
        primary: cpu,
        guards: { cpu, intervalP95Ms: p95(result.frameIntervalMs.samples, 119) },
      });
    }
  }
  return Object.fromEntries(
    Object.entries(limits).map(([key, cpu]) => [
      key,
      compare(rows.get(key) ?? [], control, candidate, {
        blocks: 5,
        required: 4,
        gain: 0.1,
        maxSpread: 0.15,
        ceilings: { intervalP95Ms: 17.7, cpu },
      }),
    ]),
  );
}
