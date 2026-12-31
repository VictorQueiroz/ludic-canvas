import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { array, expectShape, isObject, object, parseJson, string } from '../tools/lib/json.ts';

const root = resolve(import.meta.dirname, '..');

/** @type {[form: string, rule: string, source: string][]} */
const banned = [
  ['x!', 'typescript(no-non-null-assertion)', 'export const f = (x: string | undefined) => x!;'],
  ['x as unknown', 'ludic(no-erasing-assertion)', 'export const f = (x: string) => x as unknown;'],
  ['x as any', 'ludic(no-erasing-assertion)', 'export const f = (x: string) => x as any;'],
  ['x as any', 'typescript(no-explicit-any)', 'export const f = (x: string) => x as any;'],
  ['<any>x', 'ludic(no-erasing-assertion)', 'export const f = (x: string) => <any>x;'],
  ['<unknown>x', 'ludic(no-erasing-assertion)', 'export const f = (x: string) => <unknown>x;'],
  ['let a: any', 'typescript(no-explicit-any)', 'export let a: any;'],
  [
    'JSON.parse(s).a',
    'typescript(no-unsafe-member-access)',
    'export function f(s: string) { console.log(JSON.parse(s).a); }',
  ],
  ['Promise.resolve(1);', 'typescript(no-floating-promises)', 'Promise.resolve(1);\nexport {};'],
  ['void promise', 'eslint(no-void)', 'void Promise.resolve(1);\nexport {};'],
  ['void promise', 'typescript(no-floating-promises)', 'void Promise.resolve(1);\nexport {};'],
  ['void (await promise)', 'eslint(no-void)', 'void (await Promise.resolve(1));\nexport {};'],
];

/** @type {[form: string, source: string][]} */
const allowed = [
  ['as const', "export const kinds = ['a', 'b'] as const;"],
  ['an awaited promise', 'export const one = await Promise.resolve(1);'],
  [
    'narrowed unknown',
    `export function name(text: string) {
  const value: unknown = JSON.parse(text);
  return value !== null && typeof value === 'object' && 'name' in value && typeof value.name === 'string' ? value.name : '';
}`,
  ],
];

/** @type {string} */
let directory;
/** @type {Map<string, string[]>} */
const reported = new Map();

beforeAll(() => {
  // Inside the checkout, so types resolve, but in a directory Git and the repository lint ignore.
  mkdirSync(join(root, 'build'), { recursive: true });
  directory = mkdtempSync(join(root, 'build/lint-rules-'));
  for (const [index, [, , source]] of banned.entries()) writeFileSync(join(directory, `banned-${index}.ts`), source);
  for (const [index, [, source]] of allowed.entries()) writeFileSync(join(directory, `allowed-${index}.ts`), source);
  const config = parseJson(readFileSync(join(root, '.oxlintrc.json'), 'utf8'));
  if (!isObject(config)) throw new Error('Unexpected lint configuration');
  const { jsPlugins } = expectShape(config, object({ jsPlugins: array(string) }), 'lint plugins');
  writeFileSync(
    join(directory, '.oxlintrc.json'),
    // Everything except the ignored paths comes from the configuration under test.
    JSON.stringify({ ...config, ignorePatterns: [], jsPlugins: jsPlugins.map((path) => resolve(root, path)) }),
  );
  writeFileSync(
    join(directory, 'tsconfig.json'),
    JSON.stringify({ extends: '../../tsconfig.json', include: ['*.ts'] }),
  );
  const result = spawnSync(
    process.execPath,
    [
      join(root, 'node_modules/oxlint/bin/oxlint'),
      '--config',
      join(directory, '.oxlintrc.json'),
      '--no-ignore',
      '--format',
      'json',
      relative(root, directory),
    ],
    { cwd: root, encoding: 'utf8' },
  );
  if (result.error) throw result.error;
  const { diagnostics } = expectShape(
    parseJson(result.stdout),
    object({ diagnostics: array(object({ code: string, filename: string })) }),
    `lint output: ${result.stderr}`,
  );
  for (const { code, filename } of diagnostics) {
    const file = basename(filename);
    reported.set(file, [...(reported.get(file) ?? []), code]);
  }
}, 60000);
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe('type-safety lint rules', () => {
  it.each(banned.map(([form, rule], index) => ({ form, rule, index })))(
    'reports $form with $rule',
    ({ rule, index }) => {
      expect(reported.get(`banned-${index}.ts`)).toContain(rule);
    },
  );
  it.each(allowed.map(([form], index) => ({ form, index })))('accepts $form', ({ index }) => {
    expect(reported.get(`allowed-${index}.ts`)).toBeUndefined();
  });
});
