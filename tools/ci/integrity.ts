#!/usr/bin/env node
// Checks that committed files no build step regenerates are still what they claim to be:
//
//   evidence   acquired performance records match their checksums, and existing ones are unchanged
//   generated  font atlases and the font compiler match their manifests; no build step leaves a changed file
//   image      the browser jobs' container matches the installed Playwright
//
// BASE names the pull request's base commit; without it only the current files are checked.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { array, expectShape, get, isObject, number, object, parseJson, string } from '../lib/json.ts';

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const problems: string[] = [];
const matches = (file: string, expected: string, source: string) => {
  if (!existsSync(file)) problems.push(`${file} is missing; ${source} names it`);
  else if (digest(file) !== expected) problems.push(`${file} does not match ${source}`);
};

function evidence(): string {
  const root = 'docs/public/performance';
  const files = git('ls-files', '-z', '--', root);
  const covered = new Set<string>();
  for (const sidecar of files.filter((file) => file.endsWith('.sha256'))) {
    const [, hash, name] = /^([a-f0-9]{64}) [ *](\S+)\s*$/.exec(readFileSync(sidecar, 'utf8')) ?? [];
    if (!hash || !name || basename(name) !== name) {
      problems.push(`${sidecar} is not a checksum of a file beside it`);
      continue;
    }
    const file = join(dirname(sidecar), name).replaceAll('\\', '/');
    if (covered.has(file)) problems.push(`${file} has two checksums`);
    covered.add(file);
    matches(file, hash, sidecar);
  }
  for (const file of files)
    if (!/\.(sha256|md)$/.test(file) && !covered.has(file)) problems.push(`${file} has no checksum`);
  const base = process.env.BASE;
  if (base) {
    const [start = ''] = git('rev-parse', '--verify', '--end-of-options', `${base}^{commit}`);
    // Rewriting a record together with its checksum would satisfy the comparison above.
    const range = `${start.trim()}...HEAD`;
    for (const file of git('diff', '--name-only', '--no-renames', '--diff-filter=a', '-z', range, '--', root))
      if (!file.endsWith('.md')) problems.push(`${file} is an acquired record and cannot change`);
  }
  return `${covered.size} records match`;
}

const isAtlas = object({
  fonts: array(object({ atlas: string, atlasHash: string, metrics: string, metricsHash: string })),
});
const isProvenance = object({ sourceSha256: string, sha256: string, bytes: number });

function generated(): string {
  let atlases = 0;
  for (const manifest of git('ls-files', '-z', '--', '*font-atlas-manifest.json')) {
    const { fonts } = expectShape(parseJson(readFileSync(manifest, 'utf8')), isAtlas, manifest);
    for (const { atlas, atlasHash, metrics, metricsHash } of fonts) {
      matches(join(dirname(manifest), atlas), atlasHash, manifest);
      matches(join(dirname(manifest), metrics), metricsHash, manifest);
      atlases++;
    }
  }
  if (!atlases) problems.push('No font atlases found');
  const file = 'assets/fontgen-provenance.json';
  const provenance = expectShape(parseJson(readFileSync(file, 'utf8')), isProvenance, file);
  matches('assets/fontgen.wasm', provenance.sha256, file);
  matches('tools/fontgen/wasm/main.cpp', provenance.sourceSha256, `${file}; rebuild with npm run fontgen:wasm`);
  // CI has just built the package and the site, neither of which may touch a committed file.
  for (const path of [
    ...git('diff', '--name-only', '-z', '--', '.'),
    ...git('ls-files', '--others', '--exclude-standard', '-z'),
  ])
    problems.push(`${path} changes when the project is built; commit it or ignore it`);
  return `${atlases} font atlases, the font compiler and every committed file are current`;
}

function image(): string {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const images = [...workflow.matchAll(/image: mcr\.microsoft\.com\/playwright:v([\d.]+)-\w+@sha256:[a-f0-9]{64}\s/g)];
  const packages = get(parseJson(readFileSync('package-lock.json', 'utf8')), 'packages');
  if (!isObject(packages)) throw new Error('package-lock.json has no packages');
  const installed = get(packages['node_modules/@playwright/test'], 'version');
  if (!images.length) problems.push('No digest-pinned Playwright image found in ci.yml');
  for (const [, version] of images)
    if (version !== installed)
      problems.push(`ci.yml uses Playwright ${version}; the project installs ${String(installed)}`);
  return `Playwright ${String(installed)}`;
}

const checks: Record<string, () => string> = { evidence, generated, image };
const names = process.argv.slice(2);
if (!names.length) throw new Error(`Expected ${Object.keys(checks).join(', ')}`);
for (const name of names) {
  const check = Object.hasOwn(checks, name) ? checks[name] : undefined;
  if (!check) throw new Error(`Unknown check: ${name}`);
  const result = check();
  if (!problems.length) console.log(`Verified: ${result}`);
}
for (const problem of problems) console.error(`✗ ${problem}`);
if (problems.length) process.exitCode = 1;
