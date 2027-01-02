// Offline analysis only. Pair observations by block, not by arrival order.
export type Cell = 'ts-main' | 'ts-worker' | 'wasm-main' | 'wasm-worker';

export interface Observation<Name extends string = Cell> {
  block: number;
  cell: Name;
  // Identifies the matched workload, version, device, backend, isolation,
  // viewport, DPR, trace and acquisition settings, not the implementation.
  configuration: string;
  fallback: boolean;
  profile: boolean;
  // One predeclared lower-is-better metric for this contrast.
  primary: number;
  // Absolute observations, with units named by the caller.
  guards: Readonly<Record<string, number>>;
}
export interface Policy {
  blocks: number;
  required: number;
  gain: number;
  maxSpread: number;
  ceilings: Readonly<Record<string, number> & { intervalP95Ms: number }>;
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const low = sorted[sorted.length - 1 - mid],
    high = sorted[mid];
  return low === undefined || high === undefined ? NaN : (low + high) / 2;
}
const valid = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n) && n >= 0;
const inconclusive = (reason: string) => ({ status: 'inconclusive' as const, profile: false, reason });

/** Compares two cells of the block design, which may differ in one factor only. */
export function compare(rows: readonly Observation[], control: Cell, candidate: Cell, policy: Policy) {
  const [runtime, thread] = control.split('-');
  if (control === candidate || (candidate.split('-')[0] !== runtime && candidate.split('-')[1] !== thread))
    throw new Error('Change exactly one factor');
  return classify(rows, control, candidate, policy);
}

/** Applies the approved rules to any two matched variants. The caller vouches for what differs between them. */
export function classify<Name extends string>(
  rows: readonly Observation<Name>[],
  control: Name,
  candidate: Name,
  policy: Policy,
) {
  const { blocks, required, gain, maxSpread, ceilings } = policy;
  const limits = Object.entries(ceilings);
  const keys = limits.map(([key]) => key);
  if (
    !Number.isInteger(blocks) ||
    blocks < 2 ||
    !Number.isInteger(required) ||
    required <= blocks / 2 ||
    required > blocks ||
    !valid(gain) ||
    gain >= 1 ||
    !valid(maxSpread) ||
    !keys.includes('intervalP95Ms') ||
    limits.some(([, ceiling]) => !valid(ceiling))
  )
    throw new Error('Invalid comparison policy');
  if (control === candidate) throw new Error('Compare two different variants');
  const baseline = new Map<number, Observation<Name>>(),
    variant = new Map<number, Observation<Name>>();
  let configuration: string | undefined;
  for (const row of rows) {
    if (row.cell !== control && row.cell !== candidate) continue;
    if (row.profile || row.fallback) return inconclusive('diagnostic or fallback');
    configuration ??= row.configuration;
    if (!configuration || row.configuration !== configuration) return inconclusive('unmatched settings');
    if (!valid(row.primary) || keys.some((k) => !valid(row.guards[k]))) return inconclusive('missing measurement');
    const group = row.cell === control ? baseline : variant;
    if (!Number.isSafeInteger(row.block) || group.has(row.block)) return inconclusive('invalid block');
    group.set(row.block, row);
  }
  if (baseline.size !== blocks || variant.size !== blocks) return inconclusive('incomplete blocks');
  const samples: number[] = [],
    gains: number[] = [];
  const breaches = new Map(keys.map((key) => [key, 0]));
  for (const [block, base] of baseline) {
    const measured = variant.get(block);
    if (!measured || !base.primary) return inconclusive('unpaired or zero control');
    // Every guard named by the policy was validated above.
    if ((base.guards.intervalP95Ms ?? NaN) > ceilings.intervalP95Ms) return inconclusive('control missed cadence');
    samples.push(base.primary);
    gains.push((base.primary - measured.primary) / base.primary);
    for (const [key, ceiling] of limits)
      if ((measured.guards[key] ?? NaN) > ceiling) breaches.set(key, (breaches.get(key) ?? 0) + 1);
  }
  if ((Math.max(...samples) - Math.min(...samples)) / median(samples) > maxSpread)
    return inconclusive('unstable control');
  const failures = keys.filter((key) => (breaches.get(key) ?? 0) >= required);
  if (failures.length) return { status: 'regression' as const, profile: true, failures };
  if (keys.some((key) => breaches.get(key))) return inconclusive('inconsistent guardrail');
  const meetsGain = (value: number) => value >= gain - Number.EPSILON;
  if (gains.filter(meetsGain).length < required || !meetsGain(median(gains)))
    return inconclusive('insufficient improvement');
  return { status: 'pass' as const, profile: false, medianGain: median(gains) };
}
