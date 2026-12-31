import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { parsers } from 'prettier/plugins/typescript';

const path = 'src/runtime/types.ts';
function properties(source) {
  const file = parsers.typescript.parse(source, {});
  const props = file.body.find(
    (node) =>
      node.type === 'ExportNamedDeclaration' &&
      node.declaration?.type === 'TSInterfaceDeclaration' &&
      node.declaration.id.name === 'ViewProps',
  );
  if (!props) throw new Error(`Cannot find ViewProps in ${path}`);
  return new Set(
    props.declaration.body.body
      .filter((member) => member.type === 'TSPropertySignature')
      .map((member) => member.key.name ?? member.key.value),
  );
}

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
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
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
