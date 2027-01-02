import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { text } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import { planChecks, evaluateChecks, needsWasm } from '../tools/ci/policy.mjs';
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
  it('rebuilds packaged Wasm for build inputs, binaries and unavailable diffs', () => {
    for (const path of [
      'native/layout/yoga_bridge.cpp',
      'native/runtime/runtime.cpp',
      'tools/fontgen/wasm/workload.cpp',
      'tools/fontgen/build-wasm.mjs',
      'cmake/toolchains/fontgen-wasi.cmake',
      'CMakeLists.txt',
      'native/engine/check.sh',
      'native/engine/quiet.hpp',
      'native/engine/motion/spring.cpp',
      'native/compositor/painter.cpp',
      'assets/compositor.wasm',
      'tools/ci/check-wasm.sh',
      '.github/workflows/ci.yml',
      'assets/layout.wasm',
      'assets/fontgen.wasm',
    ])
      expect(needsWasm(['README.md', path])).toBe(true);
    expect(needsWasm([])).toBe(true);
    expect(needsWasm(undefined)).toBe(true);
    expect(needsWasm(['src/view.ts', 'README.md'])).toBe(false);
  });
  it('keeps package verification for prose-only changes and explains the exclusions', () => {
    expect(planChecks(['README.md', 'docs/PORTABILITY.md', '.changeset/change.md'])).toMatchObject({
      scope: 'documentation',
      required: {
        verify: true,
        'native-linux': false,
        'native-macos': false,
        'native-windows': false,
        'browser-tests': false,
        'browser-webkit': false,
      },
    });
  });
  it.each([
    'src/index.ts',
    'native/portable/macos.mm',
    'package-lock.json',
    '.github/workflows/check.yml',
    'tools/ci/policy.mjs',
    'docs/main.tsx',
    'docs/app/routes.tsx',
    'docs/public/performance/report.json',
    'new-unknown-file',
  ])('requires the full matrix for %s even alongside prose', (path) => {
    expect(planChecks(['README.md', path]).required).toEqual({
      verify: true,
      'native-linux': true,
      'native-macos': true,
      'native-windows': true,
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
 *   run(command: string, env?: Record<string, string>): Promise<{ status: number | null; stdout: string; output: string; summary: string }>;
 * }} Fixture
 */
/**
 * Starting Node dominates these tests, above all on Windows. Runs keep separate
 * files so that a test can start all of its processes at once.
 * @param {(fixture: Fixture) => Promise<void>} callback
 */
async function fixture(callback) {
  const directory = mkdtempSync(join(tmpdir(), 'ludic-ci-'));
  const eventPath = join(directory, 'event.json');
  let runs = 0;
  /** @type {Fixture['run']} */
  const run = async (command, env = {}) => {
    const id = ++runs;
    const output = join(directory, `outputs-${id}`);
    const summary = join(directory, `summary-${id}`);
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const child = spawn(process.execPath, [script, command], {
      cwd: directory,
      stdio: ['ignore', 'pipe', 'ignore'],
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
    /** @type {Promise<number | null>} */
    const closed = new Promise((done, fail) => child.once('error', fail).once('close', done));
    const [stdout, status] = await Promise.all([text(child.stdout), closed]);
    return { status, stdout, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8') };
  };
  try {
    await callback({ directory, run });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it('reports planned skips successfully but exits nonzero without a success output for failed work', async () => {
  await fixture(async ({ run }) => {
    const plan = planChecks(['README.md']);
    const needs = results(plan);
    const incomplete = { ...needs, verify: { result: 'skipped' } };
    const [passed, failed, broken] = await Promise.all([
      run('report', { CI_NEEDS: JSON.stringify(needs) }),
      run('report', { CI_NEEDS: JSON.stringify(incomplete) }),
      run('report', { CI_NEEDS: '{broken' }),
    ]);
    expect(passed.status).toBe(0);
    expect(passed.output).toBe('passed=true\n');
    expect(passed.summary).toContain('| native-macos | false | skipped |');
    expect(failed.status).toBe(1);
    expect(failed.output).toBe('');
    expect(failed.summary).toContain('verify: skipped (required)');
    expect(broken.status).toBe(1);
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

it('detects the whole PR diff, including source renamed into a prose path and deleted source', async () => {
  await fixture(async ({ directory, run }) => {
    const [base, proseHead, renamed, laterProse, deleted] = history(directory);
    /**
     * @param {string | undefined} head
     * @param {Record<string, string>} [env]
     */
    const plannedScope = async (head, env) => {
      const event = join(directory, `event-${head}.json`);
      writeFileSync(event, JSON.stringify({ pull_request: { base: { sha: base }, head: { sha: head } } }));
      const result = await run('plan', { GITHUB_EVENT_PATH: event, ...env });
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain('Change detection unavailable');
      const plan = nth(/^plan=(.*)$/m.exec(result.output) ?? [], 1);
      return get(parseJson(plan), 'scope');
    };
    expect(
      await Promise.all([
        plannedScope(proseHead),
        plannedScope(proseHead, { GITHUB_EVENT_NAME: 'push' }),
        plannedScope(proseHead, { CI_FULL: 'true' }),
        plannedScope(renamed),
        plannedScope(laterProse),
        plannedScope(deleted),
      ]),
    ).toEqual(['documentation', 'full', 'full', 'full', 'full', 'full']);
  });
});

it('selects the full suite when comparison metadata is unavailable', async () => {
  await fixture(async ({ run }) => {
    const [result, invalid] = await Promise.all([run('plan'), run('plan', { CI_FULL: 'invalid' })]);
    expect(result.status).toBe(0);
    expect(result.output).toContain('"scope":"full"');
    expect(result.output).toContain('wasm=true');
    expect(invalid.status).toBe(1);
  });
});
