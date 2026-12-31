import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { planChecks, evaluateChecks } from '../tools/ci/policy.mjs';
import { get, parseJson } from '../tools/lib/json.ts';
import { nth } from './support/narrow.ts';

/** @import { CheckPlan } from '../tools/ci/policy.mjs' */
/** @typedef {Record<string, { result: string | undefined; outputs?: { plan: string } }>} Needs */

const script = resolve('tools/ci/run.mjs');
/**
 * @param {CheckPlan} plan
 * @returns {Needs}
 */
const results = (plan) => ({
  plan: { result: 'success', outputs: { plan: JSON.stringify(plan) } },
  ...Object.fromEntries(
    Object.entries(plan.required).map(([group, required]) => [group, { result: required ? 'success' : 'skipped' }]),
  ),
});

describe('CI applicability', () => {
  it('keeps package verification for prose-only changes and explains the exclusions', () => {
    expect(planChecks(['README.md', 'docs/PORTABILITY.md', '.changeset/change.md'])).toMatchObject({
      scope: 'documentation',
      required: { verify: true, 'native-macos': false, 'browser-tests': false, 'browser-webkit': false },
    });
  });
  it.each([
    'src/index.ts',
    'native/portable/macos.mm',
    'package-lock.json',
    '.github/workflows/check.yml',
    'tools/ci/policy.mjs',
    'docs/main.tsx',
    'docs/index.html',
    'docs/public/performance/report.json',
    'new-unknown-file',
  ])('requires the full matrix for %s even alongside prose', (path) => {
    expect(planChecks(['README.md', path]).required).toEqual({
      verify: true,
      'native-macos': true,
      'browser-tests': true,
      'browser-webkit': true,
    });
  });
  it('defaults to full verification for missing, empty or invalid changes', () => {
    for (const files of [undefined, null, [], ['README.md', null]]) expect(planChecks(files).scope).toBe('full');
  });
  it('runs every group when full verification is requested, including prose-only releases', () => {
    expect(planChecks(['README.md'], { full: true }).scope).toBe('full');
  });
});

describe('required CI summaries', () => {
  it('passes after every required group succeeds', () => {
    const plan = planChecks(['src/core.ts']);
    expect(evaluateChecks(plan, results(plan)).passed).toBe(true);
  });
  it('accepts only planned exclusions and reports their skipped state', () => {
    const plan = planChecks(['README.md']);
    const report = evaluateChecks(plan, results(plan));
    expect(report.passed).toBe(true);
    expect(report.rows.find((row) => row.group === 'native-macos')).toMatchObject({
      required: false,
      result: 'skipped',
    });
  });
  it.each(['failure', 'cancelled', 'skipped', undefined])('blocks a required result of %s', (result) => {
    const plan = planChecks(['src/core.ts']);
    const needs = results(plan);
    needs['browser-tests'] = { result };
    expect(evaluateChecks(plan, needs).passed).toBe(false);
  });
  it.each(['failure', 'cancelled', undefined])('does not conceal optional work reporting %s', (result) => {
    const plan = planChecks(['README.md']);
    const needs = results(plan);
    needs['native-macos'] = { result };
    expect(evaluateChecks(plan, needs).passed).toBe(false);
  });
  it('blocks missing planning output and planning failures or cancellations', () => {
    const plan = planChecks(['README.md']);
    expect(evaluateChecks(undefined, results(plan)).passed).toBe(false);
    for (const result of ['failure', 'cancelled', 'skipped', undefined]) {
      const needs = results(plan);
      needs.plan = { result };
      expect(evaluateChecks(plan, needs).passed).toBe(false);
    }
  });
  it('rejects plans that omit checks, invent a scope, or mark required work optional', () => {
    const plan = planChecks(['src/core.ts']);
    for (const invalid of [
      { ...plan, version: 2 },
      { ...plan, scope: 'skip-everything' },
      { ...plan, reason: '' },
      { ...plan, required: {} },
      { ...plan, required: { ...plan.required, verify: false } },
      { ...plan, required: { ...plan.required, 'native-macos': false } },
    ])
      expect(evaluateChecks(invalid, results(plan)).passed).toBe(false);
  });
  it('fails when a new dependency has no policy instead of silently ignoring it', () => {
    const plan = planChecks(['src/core.ts']);
    expect(evaluateChecks(plan, { ...results(plan), additional: { result: 'failure' } }).passed).toBe(false);
  });
});

/**
 * @typedef {{
 *   directory: string;
 *   eventPath: string;
 *   run(command: string, env?: Record<string, string>): { status: number | null; stdout: string; output: string; summary: string };
 * }} Fixture
 */
/** @param {(fixture: Fixture) => void} callback */
function fixture(callback) {
  const directory = mkdtempSync(join(tmpdir(), 'ludic-ci-'));
  const output = join(directory, 'outputs');
  const summary = join(directory, 'summary');
  const eventPath = join(directory, 'event.json');
  /** @type {Fixture['run']} */
  const run = (command, env = {}) => {
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const result = spawnSync(process.execPath, [script, command], {
      cwd: directory,
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_EVENT_NAME: 'pull_request',
        CI_FULL: 'false',
        ...env,
      },
    });
    return { ...result, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8') };
  };
  try {
    callback({ directory, eventPath, run });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it('reports planned skips successfully but exits nonzero without a success output for failed work', () => {
  fixture(({ run }) => {
    const plan = planChecks(['README.md']);
    const needs = results(plan);
    const passed = run('report', { CI_NEEDS: JSON.stringify(needs) });
    expect(passed.status).toBe(0);
    expect(passed.output).toBe('passed=true\n');
    expect(passed.summary).toContain('| native-macos | false | skipped |');
    needs.verify = { result: 'skipped' };
    const failed = run('report', { CI_NEEDS: JSON.stringify(needs) });
    expect(failed.status).toBe(1);
    expect(failed.output).toBe('');
    expect(failed.summary).toContain('verify: skipped (required)');
    expect(run('report', { CI_NEEDS: '{broken' }).status).toBe(1);
  });
});

// Batch the same five commits instead of starting Git 25 times for setup.
// The planner still runs real three-dot diffs against the returned commit IDs.
/** @param {string} directory */
function history(directory) {
  execFileSync('git', ['init', '-q'], { cwd: directory });
  /**
   * @param {string} path
   * @param {string} text
   */
  const file = (path, text) => `M 100644 inline ${path}\ndata <<END\n${text}\nEND`;
  /**
   * @param {number} id
   * @param {number | null} parent
   * @param {string[]} changes
   */
  const commit = (id, parent, ...changes) =>
    [
      `commit refs/heads/fixture-${id}`,
      `mark :${id}`,
      'committer CI test <ci@example.invalid> now',
      'data 0',
      ...(parent ? [`from :${parent}`] : []),
      ...changes,
      '',
      `get-mark :${id}`,
    ].join('\n');
  const input = [
    commit(1, null, file('src/runtime.ts', 'export const value = 1;'), file('README.md', 'Before')),
    commit(2, 1, file('README.md', 'Prose only')),
    commit(3, 2, 'D README.md', 'R src/runtime.ts README.md'),
    commit(4, 3, file('README.md', 'Later prose commit')),
    commit(5, 2, 'D src/runtime.ts'),
    'done',
    '',
  ].join('\n');
  return execFileSync('git', ['fast-import', '--quiet', '--date-format=now'], {
    cwd: directory,
    encoding: 'utf8',
    input,
  })
    .trim()
    .split(/\r?\n/);
}

it('detects the whole PR diff, including source renamed into a prose path and deleted source', () => {
  fixture(({ directory, eventPath, run }) => {
    const [base, proseHead, renamed, laterProse, deleted] = history(directory);
    /**
     * @param {string | undefined} head
     * @param {Record<string, string>} [env]
     */
    const plannedScope = (head, env) => {
      writeFileSync(eventPath, JSON.stringify({ pull_request: { base: { sha: base }, head: { sha: head } } }));
      const result = run('plan', env);
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain('Change detection unavailable');
      const plan = nth(/^plan=(.*)$/m.exec(result.output) ?? [], 1);
      return get(parseJson(plan), 'scope');
    };
    expect(plannedScope(proseHead)).toBe('documentation');
    expect(plannedScope(proseHead, { GITHUB_EVENT_NAME: 'push' })).toBe('full');
    expect(plannedScope(proseHead, { CI_FULL: 'true' })).toBe('full');
    expect(plannedScope(renamed)).toBe('full');
    expect(plannedScope(laterProse)).toBe('full');
    expect(plannedScope(deleted)).toBe('full');
  });
});

it('selects the full suite when comparison metadata is unavailable', () => {
  fixture(({ run }) => {
    const result = run('plan');
    expect(result.status).toBe(0);
    expect(result.output).toContain('"scope":"full"');
    expect(run('plan', { CI_FULL: 'invalid' }).status).toBe(1);
  });
});
