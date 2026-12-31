// Turns the results CI jobs recorded into one Markdown report. No I/O beyond reading them.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { array, boolean, get, isArray, number, object, optional, parseJson, string } from '../lib/json.ts';
import type { Checked } from '../lib/json.ts';

const isGate = object({
  name: string,
  passed: boolean,
  seconds: number,
  facts: array(string),
  ctests: array(object({ passed: boolean, seconds: number })),
});
const isWasm = object({
  runtime: string,
  modules: array(object({ name: string, bytes: number, gzip: number, before: optional(number), compile: number })),
});
const isSize = object({
  published: optional(string),
  entries: array(object({ name: string, gzip: number, before: optional(number) })),
});
const isUnit = object({
  numPassedTests: number,
  numFailedTests: number,
  numPendingTests: number,
  numTodoTests: number,
  startTime: number,
  testResults: array(
    object({ endTime: number, assertionResults: array(object({ status: string, fullName: string })) }),
  ),
});
const isAudit = object({ production: number, development: number, advisories: array(string) });

export type Gate = Checked<typeof isGate> & { where: string };
export interface Suite {
  suite: string;
  where: string;
  passed: number;
  skipped: number;
  failed: string[];
  /** Failed at first, then passed on a retry. */
  flaky: string[];
  seconds: number;
}
export interface Stats {
  suites: Suite[];
  gates: Gate[];
  wasm?: Checked<typeof isWasm>;
  size?: Checked<typeof isSize>;
  audit?: Checked<typeof isAudit>;
  /** Files that could not be read, so a gap in the report is visible. */
  unreadable: string[];
}
export interface Job {
  name: string;
  conclusion: string | null;
  url: string;
  seconds: number;
}
export interface Run {
  passed: boolean;
  sha: string;
  url: string;
  jobs: Job[];
}

/** Every test in a Playwright JSON report with its outcome, by browser project. */
function browserSuites(report: unknown, suite: string): Suite[] {
  const projects = new Map<string, Suite>();
  const visit = (node: unknown, path: string[]) => {
    const title = get(node, 'title');
    const names = typeof title === 'string' && title ? [...path, title] : path;
    const specs = get(node, 'specs');
    for (const spec of isArray(specs) ? specs : []) {
      const tests = get(spec, 'tests');
      for (const test of isArray(tests) ? tests : []) {
        const where = String(get(test, 'projectName'));
        const row = projects.get(where) ?? { suite, where, passed: 0, skipped: 0, failed: [], flaky: [], seconds: 0 };
        projects.set(where, row);
        const name = [...names, String(get(spec, 'title'))].join(' › ');
        const status = get(test, 'status');
        if (status === 'expected') row.passed++;
        else if (status === 'skipped') row.skipped++;
        else if (status === 'flaky') row.flaky.push(name);
        else row.failed.push(name);
        const results = get(test, 'results');
        for (const result of isArray(results) ? results : [])
          row.seconds += Number(get(result, 'duration') ?? 0) / 1000;
      }
    }
    const suites = get(node, 'suites');
    for (const child of isArray(suites) ? suites : []) visit(child, names);
  };
  if (!isArray(get(report, 'suites'))) throw new Error('Unexpected Playwright report');
  visit(report, []);
  return [...projects.values()];
}

const checked = <T>(value: unknown, guard: (value: unknown) => value is T): T => {
  if (!guard(value)) throw new Error('Unexpected contents');
  return value;
};

/** Reads one folder per job, each named `ci-stats-<job>`. */
export function readStats(root: string): Stats {
  const stats: Stats = { suites: [], gates: [], unreadable: [] };
  const merge = (row: Suite) => {
    const same = stats.suites.find(({ suite, where }) => suite === row.suite && where === row.where);
    if (!same) stats.suites.push(row);
    else {
      same.passed += row.passed;
      same.skipped += row.skipped;
      same.seconds += row.seconds;
      same.failed.push(...row.failed);
      same.flaky.push(...row.flaky);
    }
  };
  for (const folder of readdirSync(root).sort()) {
    const where = folder.replace(/^ci-stats-/, '').replace(/^verify-/, '');
    for (const file of readdirSync(join(root, folder)).sort()) {
      if (!file.endsWith('.json')) continue;
      try {
        const value = parseJson(readFileSync(join(root, folder, file), 'utf8'));
        if (file.startsWith('gate-')) stats.gates.push({ ...checked(value, isGate), where });
        else if (file === 'wasm.json') stats.wasm = checked(value, isWasm);
        else if (file === 'size.json') stats.size = checked(value, isSize);
        else if (file === 'audit.json') stats.audit = checked(value, isAudit);
        else if (file === 'vitest.json') {
          const unit = checked(value, isUnit);
          const tests = unit.testResults.flatMap((result) => result.assertionResults);
          merge({
            suite: 'Unit',
            where,
            passed: unit.numPassedTests,
            skipped: unit.numPendingTests + unit.numTodoTests,
            failed: tests.filter(({ status }) => status === 'failed').map(({ fullName }) => fullName),
            flaky: [],
            seconds:
              (Math.max(unit.startTime, ...unit.testResults.map(({ endTime }) => endTime)) - unit.startTime) / 1000,
          });
        } else if (file === 'playwright.json') browserSuites(value, 'Browser').forEach(merge);
        else if (file === 'playwright-packed.json') browserSuites(value, 'Installed package').forEach(merge);
        else if (file === 'playwright-registry.json') browserSuites(value, 'Published package').forEach(merge);
      } catch {
        stats.unreadable.push(`${folder}/${file}`);
      }
    }
  }
  return stats;
}

const count = (value: number) => value.toLocaleString('en-US');
const time = (seconds: number) =>
  seconds < 1
    ? `${Math.round(seconds * 1000)} ms`
    : seconds < 60
      ? `${seconds.toFixed(1)} s`
      : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
const kilobytes = (bytes: number) => `${(bytes / 1000).toFixed(1)} kB`;
const change = (now: number, before: number | undefined) => {
  if (before === undefined) return 'new';
  if (now === before) return 'same';
  const difference = now - before;
  const sign = difference > 0 ? '+' : '−';
  return `${sign}${count(Math.abs(difference))} B (${sign}${Math.abs((difference / before) * 100).toFixed(1)}%)`;
};
/** Names come from the change under test: no markup, links, mentions or table cells. */
const literal = (name: string) =>
  `\`${name
    .replaceAll(/[`\r\n]+/g, "'")
    .replaceAll('|', '¦')
    .slice(0, 200)}\``;
/** Columns after the first are right-aligned unless they hold words. */
const table = (header: string[], rows: string[][], words = false) => [
  `| ${header.join(' | ')} |`,
  `| ${header.map((_, column) => (column && !words ? '--:' : '---')).join(' | ')} |`,
  ...rows.map((row) => `| ${row.join(' | ')} |`),
  '',
];
const list = (names: string[], limit = 15) => [
  ...names.slice(0, limit).map((name) => `- ${name}`),
  ...(names.length > limit ? [`- and ${count(names.length - limit)} more`] : []),
  '',
];

const labels: Record<string, string> = {
  build: 'Package build',
  'types:check': 'Generated types are current',
  typecheck: 'TypeScript',
  lint: 'Type-aware lint (oxlint)',
  test: 'Unit tests',
  'docs:build': 'Documentation build',
  'audit:public': 'Public file audit',
  'test:package': 'Packed package installs and runs',
};

export function render(stats: Stats, run: Run): string {
  const { suites, gates, wasm, size, audit } = stats;
  const executed = suites.reduce((sum, row) => sum + row.passed + row.failed.length + row.flaky.length, 0);
  const failed = suites.flatMap((row) => row.failed.map((name) => `${row.suite}, ${row.where}: ${literal(name)}`));
  const flaky = suites.flatMap((row) => row.flaky.map((name) => `${row.suite}, ${row.where}: ${literal(name)}`));
  const broken = run.jobs.filter(
    ({ conclusion }) => conclusion && !['success', 'skipped', 'neutral'].includes(conclusion),
  );
  const skipped = run.jobs.filter(({ conclusion }) => conclusion === 'skipped');
  const lines = [
    `## ${run.passed ? '✅ CI passed' : '❌ CI did not pass'}`,
    '',
    `Commit ${run.sha.slice(0, 7)} · [run details](${run.url})`,
    '',
  ];
  const outcome = [
    `**${count(executed)} tests ran**`,
    failed.length ? `**${count(failed.length)} failed**` : 'none failed',
    ...(flaky.length ? [`${count(flaky.length)} passed only on a retry`] : []),
    `${count(suites.reduce((sum, row) => sum + row.skipped, 0))} skipped`,
  ];
  const good = gates.filter(({ passed }) => passed).length;
  lines.push(`${outcome.join(', ')}. ${count(good)} of ${count(gates.length)} recorded checks passed.`, '');
  if (broken.length)
    lines.push(
      '### Jobs that did not pass',
      '',
      ...list(broken.map((job) => `[${job.name}](${job.url}): ${job.conclusion}`)),
    );
  if (failed.length) lines.push('### Failed tests', '', ...list(failed));
  if (flaky.length) lines.push('### Passed only on a retry', '', ...list(flaky));
  if (skipped.length) lines.push(`Not run for this change: ${skipped.map(({ name }) => name).join(', ')}.`, '');

  if (suites.length)
    lines.push(
      '### Tests',
      '',
      ...table(
        ['Suite', 'Where', 'Passed', 'Failed', 'Retried', 'Skipped', 'Test time'],
        suites.map((row) => [
          row.suite,
          row.where,
          count(row.passed),
          count(row.failed.length),
          count(row.flaky.length),
          count(row.skipped),
          time(row.seconds),
        ]),
      ),
    );

  if (gates.length) {
    const names = [...new Set(gates.map(({ name }) => name))];
    lines.push(
      '### Checks',
      '',
      ...table(
        ['Check', 'Result', 'Where', 'Details'],
        names.map((name) => {
          const same = gates.filter((gate) => gate.name === name);
          const failures = same.filter(({ passed }) => !passed);
          return [
            labels[name] ?? name,
            failures.length ? '❌ failed' : '✅ passed',
            (failures.length ? failures : same).map(({ where }) => where).join(', '),
            [...new Set(same.flatMap((gate) => gate.facts))].join('; ') || '–',
          ];
        }),
        true,
      ),
    );
  }

  const contracts = gates.flatMap(({ where, ctests }) =>
    ctests.map(({ passed, seconds }, index) => [
      `C++23 engine contract, ${['native release build', 'native with address and undefined-behavior sanitizers', 'WebAssembly in Node.js'][index] ?? 'other'}`,
      where,
      passed ? '✅ passed' : '❌ failed',
      time(seconds),
    ]),
  );
  if (wasm || contracts.length) lines.push('### WebAssembly and C++', '');
  if (contracts.length) lines.push(...table(['Test', 'Where', 'Result', 'Time'], contracts, true));
  if (wasm)
    lines.push(
      `Runtime: ${wasm.runtime}. Compile times come from a shared runner, so compare them only roughly.`,
      '',
      ...table(
        ['Module', 'Size', 'Compressed', 'Change from base', 'Compile'],
        wasm.modules.map((module) => [
          module.name,
          kilobytes(module.bytes),
          kilobytes(module.gzip),
          change(module.bytes, module.before),
          `${module.compile.toFixed(2)} ms`,
        ]),
      ),
    );

  if (size)
    lines.push(
      '### JavaScript download size',
      '',
      ...table(
        ['Import', 'Minified and compressed', size.published ? `Change from ${size.published} on npm` : 'Change'],
        size.entries.map(({ name, gzip, before }) => [
          name,
          kilobytes(gzip),
          size.published ? change(gzip, before) : 'not compared',
        ]),
      ),
    );

  if (audit) {
    const none = !audit.production && !audit.development;
    lines.push(
      '### Known vulnerabilities',
      '',
      none
        ? 'None in the dependencies.'
        : `${count(audit.production)} in what the package installs, ${count(audit.development)} in development tools only.`,
      '',
      ...(none ? [] : list(audit.advisories)),
    );
  }

  const slowest = run.jobs
    .filter(({ conclusion }) => conclusion && conclusion !== 'skipped')
    .sort((a, b) => b.seconds - a.seconds);
  if (slowest.length)
    lines.push(
      '<details><summary>Job times</summary>',
      '',
      ...table(
        ['Job', 'Time'],
        slowest.map((job) => [`[${job.name}](${job.url})`, time(job.seconds)]),
      ),
      '</details>',
      '',
    );
  if (stats.unreadable.length) lines.push(`Could not read: ${stats.unreadable.map(literal).join(', ')}.`, '');
  return lines.join('\n');
}

const marker = /^<!-- ludic-ci-report run=(\d+) attempt=(\d+) -->\n/;
const pending = /^> ⏳ .*\n\n/;
export interface Attempt {
  run: number;
  attempt: number;
}

export const isReport = (body: string) => marker.test(body);

/** False when the comment already shows a later run than this one. */
export function supersedes(body: string, { run, attempt }: Attempt): boolean {
  const [, shownRun, shownAttempt] = marker.exec(body) ?? [];
  return Number(shownRun ?? 0) < run || (Number(shownRun) === run && Number(shownAttempt) <= attempt);
}

export const comment = (report: string, { run, attempt }: Attempt) =>
  `<!-- ludic-ci-report run=${run} attempt=${attempt} -->\n${report}`;

/** Marks a run as started and keeps the previous results, which name their own commit. */
export function announce(previous: string | undefined, sha: string, url: string, at: Attempt): string {
  const results = (previous ?? '').replace(marker, '').replace(pending, '');
  const note = results ? ' The results below are from an earlier run.' : '';
  return comment(`> ⏳ [CI is running](${url}) for ${sha.slice(0, 7)}.${note}\n\n${results}`, at);
}
