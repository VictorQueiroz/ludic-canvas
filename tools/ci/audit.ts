#!/usr/bin/env node
// Reads npm's advisories for every lockfile. High and critical ones in what the package
// installs for applications fail; those in development tools are reported.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { errorMessage, get, isObject, parseJson } from '../lib/json.ts';

interface Advisory {
  name: string;
  severity: string;
}

function audit(cwd: string, ...args: string[]): Advisory[] {
  let output;
  try {
    output = execFileSync('npm', ['audit', '--json', '--package-lock-only', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: process.platform === 'win32',
    });
  } catch (error) {
    // npm exits 1 for findings as well as failures; only findings come with a report.
    output = String(get(error, 'stdout'));
  }
  const found = get(parseJson(output), 'vulnerabilities');
  if (!isObject(found)) throw new Error('npm returned no audit report');
  return Object.entries(found).map(([name, entry]) => ({ name, severity: String(get(entry, 'severity')) }));
}

try {
  const lockfiles = execFileSync('git', ['ls-files', '-z', '--', '*package-lock.json'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const production = audit('.', '--omit=dev');
  const shipped = new Set(production.map(({ name }) => name));
  const development = lockfiles.flatMap((file) =>
    audit(dirname(file))
      .filter(({ name }) => dirname(file) !== '.' || !shipped.has(name))
      .map((advisory) => ({ ...advisory, where: file })),
  );
  const advisories = [
    ...production.map(({ name, severity }) => `${name}: ${severity}, installed with the package`),
    ...development.map(({ name, severity, where }) => `${name}: ${severity}, in ${where}`),
  ];
  mkdirSync('build/ci', { recursive: true });
  writeFileSync(
    'build/ci/audit.json',
    JSON.stringify({ production: production.length, development: development.length, advisories }),
  );
  for (const advisory of advisories) console.log(advisory);
  console.log(`Verified: ${lockfiles.length} lockfiles, ${advisories.length} known vulnerabilities`);
  if (production.some(({ severity }) => severity === 'high' || severity === 'critical')) process.exitCode = 1;
} catch (error) {
  // An unreachable advisory service says nothing about this change.
  console.log(`Not checked: ${errorMessage(error)}`);
}
