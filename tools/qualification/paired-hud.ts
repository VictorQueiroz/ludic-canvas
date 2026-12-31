import { isDeepStrictEqual } from 'node:util';
import { compare, type Cell, type Observation } from './contrast.ts';

// #104: specific to the measured 60 Hz 680M profile. No extrapolation
// to emulation or other devices. This gate classifies CPU and cadence only.
const limits = { 'static-hud': 3.7, telemetry: 2.4, 'inventory-scroll': 10.3, 'responsive-layout': 3.9 };
interface Hud {
  suite: string;
  workloadVersion: string;
  revision: string;
  distribution: string;
  environment: {
    gpu: string;
    userAgent: string;
    hardwareLabel: string;
    devicePixelRatio: number;
    viewport: { width: number; height: number };
  };
  configuration: {
    profile: boolean;
    order: string;
    warmupFrames: number;
    sampleFrames: number;
    lifecycleCycles: number;
  };
  acquisition: { tracing: boolean };
  errors: unknown[];
  diagnostics: unknown[];
  lifecycle: { remainingMirrors: number }[];
  results: { workload: string; cpuFrameMs: { samples: number[] }; frameIntervalMs: { samples: number[] } }[];
}
export interface Run {
  block: number;
  requested: Cell;
  actual: Cell;
  isolation: boolean;
  backend: string;
  refreshHz: number;
  report: Hud;
}
function p95(values: number[], length: number) {
  if (values.length !== length || !values.every((v) => Number.isFinite(v) && v >= 0))
    throw new Error('Invalid raw samples');
  return values.toSorted((a, b) => a - b)[Math.ceil(length * 0.95) - 1]!;
}
export function pairedHud(runs: Run[], control: Cell, candidate: Cell, reference: string, revision: string) {
  const match = runs.filter((r) => r.requested === control || r.requested === candidate);
  if (!match.length || ![reference, revision].every((r) => /^[a-f0-9]{40}$/.test(r)))
    throw new Error('Missing pinned comparison');
  let settings: unknown;
  const rows = new Map(Object.keys(limits).map((k) => [k, [] as Observation[]]));
  for (const run of match) {
    const r = run.report;
    const { order, ...config } = r.configuration;
    const environment = r.environment;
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
      compare(rows.get(key)!, control, candidate, {
        blocks: 5,
        required: 4,
        gain: 0.1,
        maxSpread: 0.15,
        ceilings: { intervalP95Ms: 17.7, cpu },
      }),
    ]),
  );
}
