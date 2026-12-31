import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { parsers } from 'prettier/plugins/typescript';
import { get, isArray } from '../lib/json.ts';

/** @import { ParserOptions } from 'prettier' */

const path = 'src/runtime/types.ts';
/**
 * @param {string} source
 * @returns {Set<string>}
 */
function properties(source) {
  // The syntax tree is untyped and this parser reads no required options.
  /** @type {unknown} */
  const file = parsers.typescript.parse(source, /** @type {ParserOptions} */ ({}));
  const body = get(file, 'body');
  const props = (isArray(body) ? body : []).find(
    (node) =>
      get(node, 'type') === 'ExportNamedDeclaration' &&
      get(node, 'declaration', 'type') === 'TSInterfaceDeclaration' &&
      get(node, 'declaration', 'id', 'name') === 'ViewProps',
  );
  const members = get(props, 'declaration', 'body', 'body');
  if (!isArray(members)) throw new Error(`Cannot find ViewProps in ${path}`);
  return new Set(
    members
      .filter((member) => get(member, 'type') === 'TSPropertySignature')
      .map((member) => String(get(member, 'key', 'name') ?? get(member, 'key', 'value'))),
  );
}

/**
 * @param {string} before
 * @param {string} after
 * @param {readonly string[]} entries
 */
export function checkViewProps(before, after, entries) {
  const existing = properties(before);
  const added = [...properties(after)].filter((name) => !existing.has(name));
  if (!added.length) return;
  if (
    !entries.some((entry) =>
      /^---\r?\n[^]*?^['"]?ludic-canvas['"]?:\s*(patch|minor|major)\s*\r?\n---\s*\S/m.test(entry),
    )
  )
    throw new Error(`Add a package changeset describing new ViewProps: ${added.join(', ')}`);
}

if (import.meta.main) {
  const {
    positionals: [base, head],
  } = parseArgs({ allowPositionals: true });
  if (![base, head].every((sha) => /^[a-f0-9]{40}$/.test(sha))) throw new Error('Expected PR base and head SHAs');
  const git = (/** @type {string[]} */ ...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
  const start = git('merge-base', base, head);
  const before = git('show', `${start}:${path}`);
  const after = git('show', `${head}:${path}`);
  if (before !== after) {
    const entries = git('diff', '--diff-filter=AM', '--name-only', '-z', start, head, '--', '.changeset/')
      .split('\0')
      .filter((name) => /^\.changeset\/(?!README\.md$)[^/]+\.md$/.test(name))
      .map((name) => git('show', `${head}:${name}`));
    checkViewProps(before, after, entries);
  }
}
