import { get, isArray, isObject } from '../lib/json.ts';

/** @typedef {{ version: number; scope: 'documentation' | 'full'; reason: string; required: Record<string, boolean> }} CheckPlan */
/** @typedef {{ group: string; required: unknown; result: unknown; accepted: boolean }} CheckRow */
/** @typedef {{ passed: boolean; errors: string[]; rows: CheckRow[] }} CheckReport */

export const groups = ['verify', 'native-linux', 'native-macos', 'native-windows', 'browser-tests', 'browser-webkit'];

const wasmInputs = [
  'native/layout/',
  'native/runtime/',
  // Its module takes the engine's motion code and wire header.
  'native/compositor/',
  'native/engine/',
  'tools/fontgen/',
  'tools/toolchain/',
  'tools/ci/',
  'cmake/',
  'CMakeLists.txt',
  'CMakePresets.json',
  'assets/compositor.wasm',
  'assets/layout.wasm',
  'assets/fontgen',
  '.github/workflows/',
  'package.json',
];

// Full runs (including releases) have no path list. Never skip on an empty diff.
/** @param {string[] | undefined} files */
export function needsWasm(files) {
  return !files?.length || files.some((path) => wasmInputs.some((input) => path.startsWith(input)));
}

// Keep this allowlist narrow. Generated pages, assets, examples, workflow changes
// and unknown paths must exercise the complete runtime matrix.
const prose = (/** @type {string} */ path) => /^(?:[^/]+\.md|docs\/[^/]+\.md|\.changeset\/[^/]+\.md)$/.test(path);

/**
 * @param {unknown} files Changed paths; anything but a list of strings selects the full suite.
 * @param {{ full?: boolean }} [options]
 * @returns {CheckPlan}
 */
export function planChecks(files, { full = false } = {}) {
  const documentationOnly =
    !full && isArray(files) && files.length > 0 && files.every((path) => typeof path === 'string' && prose(path));
  return {
    version: 1,
    scope: documentationOnly ? 'documentation' : 'full',
    reason: documentationOnly
      ? 'Only allowlisted prose changed; package, type, unit, documentation and formatting checks still run.'
      : 'Full verification requested, runtime/unknown paths changed, or change detection was unavailable.',
    required: Object.fromEntries(groups.map((group) => [group, group === 'verify' || !documentationOnly])),
  };
}

/**
 * Both arguments come from workflow metadata and may be missing or malformed.
 * @param {unknown} plan
 * @param {unknown} needs
 * @returns {CheckReport}
 */
export function evaluateChecks(plan, needs) {
  /** @type {string[]} */
  const errors = [];
  /** @type {CheckRow[]} */
  const rows = [];
  const scope = get(plan, 'scope');
  const planned = get(plan, 'required');
  if (get(needs, 'plan', 'result') !== 'success') errors.push('The planning job did not succeed.');
  const expected = planChecks(['README.md'], { full: scope !== 'documentation' });
  if (
    get(plan, 'version') !== 1 ||
    (scope !== 'documentation' && scope !== 'full') ||
    get(plan, 'reason') !== expected.reason ||
    !isObject(planned) ||
    Object.keys(planned).length !== groups.length ||
    groups.some((group) => planned[group] !== expected.required[group])
  )
    errors.push('The check plan is missing or invalid.');
  for (const group of Object.keys(isObject(needs) ? needs : {}))
    if (group !== 'plan' && !groups.includes(group)) errors.push(`Unrecognized dependency: ${group}.`);
  for (const group of groups) {
    const result = get(needs, group, 'result');
    const required = get(planned, group);
    const accepted = result === 'success' || (required === false && result === 'skipped');
    rows.push({ group, required, result: result ?? 'missing', accepted });
    if (!accepted) errors.push(`${group}: ${result ?? 'missing'}${required === false ? '' : ' (required)'}.`);
  }
  return { passed: errors.length === 0, errors, rows };
}

/** @param {CheckReport} report */
export function summarizeChecks(report) {
  return [
    '## CI result',
    '',
    '| Group | Required | Result |',
    '| --- | --- | --- |',
    ...report.rows.map(({ group, required, result }) => `| ${group} | ${String(required)} | ${result} |`),
    '',
    ...report.errors.map((error) => `- ${error}`),
    '',
    report.passed ? 'All applicable checks passed.' : 'CI did not satisfy the check plan.',
    '',
  ].join('\n');
}
