import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changes, isChangeset, normalize, surface } from '../tools/ci/api.ts';
import { ctests, facts } from '../tools/ci/facts.ts';
import { announce, comment, isReport, readStats, render, supersedes } from '../tools/ci/report.ts';
import { get, parseJson } from '../tools/lib/json.ts';

let folder = '';
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'ludic-ci-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const write = (path: string, value: unknown) => {
  const file = join(folder, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
};
const browser = (projectName: string, tests: Record<string, string>) => ({
  suites: [
    {
      title: 'editing.spec.ts',
      specs: Object.entries(tests).map(([title, status]) => ({
        title,
        tests: [{ projectName, status, results: [{ duration: 1500 }] }],
      })),
      suites: [{ title: 'nested', specs: [{ title: 'inner', tests: [{ projectName, status: 'expected' }] }] }],
    },
  ],
});
const gate = (name: string, passed: boolean, more = {}) => ({
  name,
  passed,
  seconds: 2,
  facts: [],
  ctests: [],
  ...more,
});
const run = { passed: true, sha: 'a'.repeat(40), url: 'https://ci.invalid/run', jobs: [] };

describe('the CI report', () => {
  it('counts each suite, merging the shards of one browser', () => {
    write('ci-stats-browser-chromium-0/playwright.json', browser('chromium', { types: 'expected', pastes: 'skipped' }));
    write('ci-stats-browser-chromium-1/playwright.json', browser('chromium', { drags: 'flaky', drops: 'unexpected' }));
    write('ci-stats-verify-windows-latest/vitest.json', {
      numPassedTests: 7,
      numFailedTests: 1,
      numPendingTests: 2,
      numTodoTests: 1,
      startTime: 1000,
      testResults: [{ endTime: 4000, assertionResults: [{ status: 'failed', fullName: 'layout wraps' }] }],
    });
    const { suites } = readStats(folder);
    expect(suites).toEqual([
      {
        suite: 'Browser',
        where: 'chromium',
        passed: 3,
        skipped: 1,
        failed: ['editing.spec.ts › drops'],
        flaky: ['editing.spec.ts › drags'],
        seconds: 6,
      },
      {
        suite: 'Unit',
        where: 'windows-latest',
        passed: 7,
        skipped: 3,
        failed: ['layout wraps'],
        flaky: [],
        seconds: 3,
      },
    ]);
    const report = render(readStats(folder), { ...run, passed: false });
    expect(report).toContain('❌ CI did not pass');
    expect(report).toContain('**13 tests ran**, **2 failed**, 1 passed only on a retry, 4 skipped.');
    expect(report).toContain('- Unit, windows-latest: `layout wraps`');
  });

  it('shows gates, the native and WebAssembly contracts, and size changes', () => {
    const contract = [0.004, 0.04, 0.4].map((seconds) => ({ passed: true, seconds }));
    write('ci-stats-verify-ubuntu-24.04/gate-lint.json', gate('lint', true, { facts: ['508 files, 13 rules'] }));
    write('ci-stats-verify-ubuntu-24.04/gate-engine.json', gate('Engine', true, { ctests: contract }));
    write('ci-stats-verify-macos-latest/gate-lint.json', gate('lint', false));
    write('ci-stats-verify-ubuntu-24.04/wasm.json', {
      runtime: 'Node.js 26',
      modules: [{ name: 'engine.wasm', bytes: 2000, gzip: 900, before: 1000, compile: 0.5 }],
    });
    const report = render(readStats(folder), run);
    expect(report).toContain('| Type-aware lint (oxlint) | ❌ failed | macos-latest | 508 files, 13 rules |');
    expect(report).toContain('WebAssembly in Node.js | ubuntu-24.04 | ✅ passed | 400 ms |');
    expect(report).toContain('| engine.wasm | 2.0 kB | 0.9 kB | +1,000 B (+100.0%) | 0.50 ms |');
  });

  it('names jobs that failed and results it could not read, and never invents them', () => {
    write('ci-stats-verify-ubuntu-24.04/vitest.json', '{"numPassedTests":');
    const report = render(readStats(folder), {
      ...run,
      passed: false,
      jobs: [
        { name: 'verify (ubuntu-24.04)', conclusion: 'failure', url: 'https://ci.invalid/job', seconds: 90 },
        { name: 'native-macos', conclusion: 'skipped', url: 'https://ci.invalid/mac', seconds: 0 },
        { name: 'report', conclusion: null, url: 'https://ci.invalid/report', seconds: 0 },
      ],
    });
    expect(report).toContain('- [verify (ubuntu-24.04)](https://ci.invalid/job): failure');
    expect(report).toContain('Not run for this change: native-macos.');
    expect(report).toContain('Could not read: `ci-stats-verify-ubuntu-24.04/vitest.json`.');
    expect(report).toContain('**0 tests ran**');
  });

  it('keeps test names from adding markup or mentioning people', () => {
    const name = '`x` @someone | [link](https://bad.invalid)\n## heading';
    write('ci-stats-browser-webkit/playwright.json', browser('webkit', { [name]: 'unexpected' }));
    const line = render(readStats(folder), run)
      .split('\n')
      .find((row) => row.includes('@someone'));
    expect(line).toBe("- Browser, webkit: `editing.spec.ts › 'x' @someone ¦ [link](https://bad.invalid)'## heading`");
  });
});

describe('the report comment', () => {
  it('keeps earlier results while a new run is in progress, without stacking notices', () => {
    const first = announce(undefined, run.sha, run.url, { run: 5, attempt: 1 });
    expect(isReport(first)).toBe(true);
    expect(first).not.toContain('earlier run');
    const again = announce(
      announce(comment('## results', { run: 5, attempt: 1 }), run.sha, run.url, { run: 6, attempt: 1 }),
      run.sha,
      run.url,
      { run: 7, attempt: 1 },
    );
    expect(again.match(/CI is running/g)).toHaveLength(1);
    expect(again).toContain('## results');
  });
  it('is not overwritten by an older run or attempt', () => {
    const shown = comment('', { run: 6, attempt: 2 });
    expect(supersedes(shown, { run: 5, attempt: 9 })).toBe(false);
    expect(supersedes(shown, { run: 6, attempt: 1 })).toBe(false);
    expect(supersedes(shown, { run: 6, attempt: 2 })).toBe(true);
    expect(supersedes(shown, { run: 7, attempt: 1 })).toBe(true);
  });

  it('updates its own comment, ignores look-alikes, and stays quiet for an outdated commit', async () => {
    const requests: string[] = [];
    let head = run.sha;
    const comments = [
      { id: 1, user: { login: 'someone' }, body: comment('copied', { run: 1, attempt: 1 }) },
      { id: 2, user: { login: 'github-actions[bot]' }, body: comment('old', { run: 1, attempt: 1 }) },
    ];
    const server = createServer((request, response) => {
      const path = String(request.url);
      if (request.method !== 'GET') requests.push(`${String(request.method)} ${path}`);
      const reply = path.includes('/jobs')
        ? { jobs: [] }
        : path.includes('/pulls/')
          ? { head: { sha: head } }
          : path.includes('?per_page')
            ? comments
            : {};
      response.setHeader('content-type', 'application/json').end(JSON.stringify(reply));
    });
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    const report = async (writable: boolean) => {
      const child = spawn(process.execPath, [resolve('tools/ci/comment.ts'), 'report', folder], {
        env: {
          ...process.env,
          GITHUB_STEP_SUMMARY: '',
          GITHUB_API_URL: `http://127.0.0.1:${String(get(server.address(), 'port'))}`,
          GITHUB_SERVER_URL: 'https://ci.invalid',
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_RUN_ID: '9',
          GITHUB_RUN_ATTEMPT: '1',
          GITHUB_TOKEN: 'test',
          PULL_REQUEST: '3',
          HEAD_SHA: run.sha,
          CAN_COMMENT: String(writable),
        },
      });
      const closed = new Promise((done) => child.on('close', done));
      const errors = await text(child.stderr);
      expect(await closed, errors).toBe(0);
    };
    try {
      await report(true);
      expect(requests).toEqual(['PATCH /repos/o/r/issues/comments/2']);
      await report(false);
      head = 'b'.repeat(40);
      await report(true);
      expect(requests).toHaveLength(1);
    } finally {
      server.close();
    }
  });
});

describe('recorded gates', () => {
  it('reads what the tools say about their work', () => {
    expect(
      facts(
        '\u001b[32mFinished in 2.0s on 508 files with 13 rules using 4 threads.\u001b[0m\nclang-tidy: 42 translation units, 0 with findings\n',
      ),
    ).toEqual(['508 files, 13 rules', '42 translation units']);
    expect(
      ctests(
        '1/1 Test #1: engine-contract ....   Passed    0.40 sec\n1/1 Test #1: engine-contract ....***Failed    0.10 sec',
      ),
    ).toEqual([
      { passed: true, seconds: 0.4 },
      { passed: false, seconds: 0.1 },
    ]);
  });
  it('runs npm on every platform', () => {
    const output = execFileSync(process.execPath, [resolve('tools/ci/gate.ts'), 'npm', '--', 'npm', '--version'], {
      cwd: folder,
      encoding: 'utf8',
    });
    expect(output).toMatch(/^\d+\.\d+\.\d+/);
  });
  it('fails with its command and records the failure', () => {
    const failing = () =>
      execFileSync(
        process.execPath,
        [resolve('tools/ci/gate.ts'), 'A gate', '--', process.execPath, '-e', 'process.exit(3)'],
        {
          cwd: folder,
          stdio: 'pipe',
        },
      );
    expect(failing).toThrow(expect.objectContaining({ status: 3 }));
    expect(parseJson(readFileSync(join(folder, 'build/ci/gate-a-gate.json'), 'utf8'))).toMatchObject({
      name: 'A gate',
      passed: false,
    });
  });
});

describe('public type changes', () => {
  const declare = (root: string, inner: string) => {
    write(`${root}/package.json`, { exports: { '.': { types: './dist/index.d.ts' }, './x.wasm': './x.wasm' } });
    write(`${root}/dist/index.d.ts`, "export type { Inner } from './inner.ts';\n");
    write(`${root}/dist/inner.d.ts`, inner);
    write(`${root}/dist/unreached.d.ts`, `${root}`);
    return surface(join(folder, root));
  };
  it('compares only what an entry point reaches, without comments or private members', () => {
    const before = declare('a', 'export class Inner {\n  private a;\n  label?: string;\n}');
    const same = declare('b', '/** Docs. */\nexport class Inner {\n    private b;\n    label?: string;\n}\n');
    const other = declare('c', 'export class Inner {\n  label?: number;\n}');
    expect(changes(before, same)).toEqual([]);
    expect(changes(before, other)).toEqual(['dist/inner.d.ts']);
    expect(normalize('// note\nexport {};\n')).toBe('export {};');
  });
  it('accepts notes for this package or a deliberately empty changeset', () => {
    expect(isChangeset("---\n'ludic-canvas': minor\n---\n\nAdd it.\n")).toBe(true);
    expect(isChangeset('---\n---\n')).toBe(true);
    expect(isChangeset("---\n'other': minor\n---\n\nAdd it.\n")).toBe(false);
  });
});

describe('committed evidence', () => {
  it('rejects a changed record even when its checksum was updated too', () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' }).trim();
    const commit = () => {
      git('add', '-A');
      git('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-qm', 'x', '--no-verify');
      return git('rev-parse', 'HEAD');
    };
    const record = (name: string, body: string) => {
      write(`docs/public/performance/${name}`, body);
      const hash = createHash('sha256').update(body).digest('hex');
      write(`docs/public/performance/${name}.sha256`, `${hash}  ${name}\n`);
    };
    const check = (BASE: string) =>
      execFileSync(process.execPath, [join(folder, 'tools/ci/integrity.ts'), 'evidence'], {
        cwd: folder,
        env: { ...process.env, BASE },
        encoding: 'utf8',
        stdio: 'pipe',
      });
    for (const file of ['tools/ci/integrity.ts', 'tools/lib/json.ts']) {
      mkdirSync(join(folder, dirname(file)), { recursive: true });
      cpSync(file, join(folder, file));
    }
    git('init', '-q');
    record('run-1.json', '{"a":1}');
    const base = commit();
    record('run-2.json', '{"a":2}');
    commit();
    expect(check(base)).toContain('2 records match');
    write('docs/public/performance/run-2.json', '{"a":3}');
    expect(() => check(base)).toThrow(/run-2\.json does not match/);
    record('run-1.json', '{"a":9}');
    commit();
    expect(() => check(base)).toThrow(/run-1\.json is an acquired record and cannot change/);
    expect(existsSync(join(folder, 'docs/public/performance/run-1.json'))).toBe(true);
  }, 20000);
});
