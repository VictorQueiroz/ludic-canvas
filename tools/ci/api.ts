#!/usr/bin/env node
// Requires release notes when the types an application can import change.
//
//   node tools/ci/api.ts <base> <head>
//
// Both sides are the declarations the package ships, reached from its entry points.
// A change no application can notice still passes with an empty changeset
// (`npx changeset --empty`), which records that decision for review.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { get, isObject, parseJson } from '../lib/json.ts';

/** Declarations without comments, private members or layout. */
export const normalize = (source: string): string =>
  source
    .replaceAll(/\/\*[^]*?\*\/|^\s*\/\/.*$/gm, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^(static )?(private |#private;)/.test(line))
    .join('\n');

/** The package's public surface: its export map and every declaration an entry reaches. */
export function surface(root: string): Map<string, string> {
  const exports = get(parseJson(readFileSync(join(root, 'package.json'), 'utf8')), 'exports');
  if (!isObject(exports)) throw new Error('package.json has no exports');
  const found = new Map([['package.json exports', JSON.stringify(exports)]]);
  const queue = Object.values(exports).flatMap((target) => {
    const types = get(target, 'types');
    return typeof types === 'string' ? [join(root, types)] : [];
  });
  if (!queue.length) throw new Error('package.json exports no declarations');
  for (const file of queue) {
    const name = relative(root, file).replaceAll('\\', '/');
    if (found.has(name)) continue;
    const source = normalize(readFileSync(file, 'utf8'));
    found.set(name, source);
    for (const [, specifier] of source.matchAll(/(?:from |import\(|import )['"](\.[^'"]+)['"]/g))
      queue.push(resolve(dirname(file), String(specifier).replace(/\.(js|ts|tsx)$/, '.d.ts')));
  }
  return found;
}

export function changes(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((name) => before.get(name) !== after.get(name))
    .sort();
}

/** A changeset for this package, or a deliberately empty one. */
export const isChangeset = (entry: string): boolean =>
  /^---\r?\n\s*---/.test(entry) ||
  /^---\r?\n[^]*?^['"]?ludic-canvas['"]?:\s*(patch|minor|major)\s*\r?\n---\s*\S/m.test(entry);

if (import.meta.main) {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
  const [base = '', head = ''] = process.argv
    .slice(2)
    .map((revision) => git('rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`).trim());
  if (!base || !head) throw new Error('Expected base and head commits');
  const start = git('merge-base', base, head).trim();
  // Inside the checkout, so the older sources find the installed dependencies.
  const folder = resolve('build/ci-api');
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const archive = join(folder, 'base.tar');
  git('archive', '-o', archive, start, 'src', 'package.json', 'tsconfig.json', 'tsconfig.build.json');
  execFileSync('tar', ['-xf', archive, '-C', folder]);
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', join(folder, 'tsconfig.build.json')], {
    stdio: 'inherit',
  });
  if (!existsSync('dist/index.d.ts')) throw new Error('Build the package first');
  const after = surface(resolve('.'));
  const changed = changes(surface(folder), after);
  const entries = git('diff', '--diff-filter=AM', '--name-only', '-z', start, head, '--', '.changeset/')
    .split('\0')
    .filter((name) => /^\.changeset\/(?!README\.md$)[^/]+\.md$/.test(name))
    .map((name) => git('show', `${head}:${name}`));
  if (changed.length && !entries.some(isChangeset)) {
    console.error('The public types changed. Describe it with `npx changeset`, or add an empty one with');
    console.error('`npx changeset --empty` if no application can notice:');
    for (const name of changed) console.error(`✗ ${name}`);
    process.exitCode = 1;
  } else
    console.log(
      `Verified: ${after.size - 1} public declaration files, ${changed.length ? `${changed.length} changed with release notes` : 'unchanged'}`,
    );
}
