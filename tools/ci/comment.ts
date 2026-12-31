#!/usr/bin/env node
// Keeps one pull request comment current with the latest CI run.
//
//   node tools/ci/comment.ts announce         a run started
//   node tools/ci/comment.ts report <folder>  it finished; the folder holds each job's results
import { appendFileSync } from 'node:fs';
import { get, isArray } from '../lib/json.ts';
import { announce, comment, isReport, readStats, render, supersedes } from './report.ts';

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const repository = env('GITHUB_REPOSITORY');
const sha = env('HEAD_SHA');
const pull = Number(env('PULL_REQUEST'));
const at = { run: Number(env('GITHUB_RUN_ID')), attempt: Number(env('GITHUB_RUN_ATTEMPT')) };
const url = `${env('GITHUB_SERVER_URL')}/${repository}/actions/runs/${at.run}`;

async function api(path: string, method = 'GET', body?: object): Promise<unknown> {
  const response = await fetch(`${env('GITHUB_API_URL')}/repos/${repository}/${path}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${env('GITHUB_TOKEN')}`,
      'x-github-api-version': '2022-11-28',
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.json();
}
async function pages(path: string, field?: string): Promise<unknown[]> {
  const all: unknown[] = [];
  for (let page = 1; ; page++) {
    const result = await api(`${path}?per_page=100&page=${page}`);
    const items = field ? get(result, field) : result;
    if (!isArray(items)) throw new Error(`Unexpected response from ${path}`);
    all.push(...items);
    if (items.length < 100) return all;
  }
}

async function publish(write: (previous: string | undefined) => string): Promise<void> {
  const current = get(await api(`pulls/${pull}`), 'head', 'sha');
  if (current !== sha) return console.log('A newer commit was pushed; its own run reports.');
  const existing = (await pages(`issues/${pull}/comments`)).find(
    (item) => get(item, 'user', 'login') === 'github-actions[bot]' && isReport(String(get(item, 'body'))),
  );
  const body = existing === undefined ? undefined : String(get(existing, 'body'));
  if (body !== undefined && !supersedes(body, at)) return console.log('A later run already reported.');
  if (existing !== undefined)
    await api(`issues/comments/${String(get(existing, 'id'))}`, 'PATCH', { body: write(body) });
  else await api(`issues/${pull}/comments`, 'POST', { body: write(undefined) });
}

const [mode, folder] = process.argv.slice(2);
// Pull requests from forks and Dependabot get a read-only token.
const writable = process.env.CAN_COMMENT === 'true';
if (mode === 'announce') {
  if (writable) await publish((previous) => announce(previous, sha, url, at));
} else if (mode === 'report' && folder) {
  const jobs = (await pages(`actions/runs/${at.run}/attempts/${at.attempt}/jobs`, 'jobs')).map((job) => {
    const conclusion = get(job, 'conclusion');
    return {
      name: String(get(job, 'name')).replace(/^checks \/ /, ''),
      conclusion: typeof conclusion === 'string' ? conclusion : null,
      url: String(get(job, 'html_url')),
      seconds: (Date.parse(String(get(job, 'completed_at'))) - Date.parse(String(get(job, 'started_at')))) / 1000 || 0,
    };
  });
  const passed = process.env.RESULT === 'success' && process.env.PASSED === 'true';
  const report = render(readStats(folder), { passed, sha, url, jobs });
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  if (writable) await publish(() => comment(report, at));
} else throw new Error('Expected announce, or report and a folder');
