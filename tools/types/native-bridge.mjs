// Derives the global `__ludicNative` type used by the plain-JavaScript native
// fixtures from the module-private NativeBridge interface of the SDK.
// Usage: node tools/types/native-bridge.mjs [--check]
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { root, writeGenerated } from '../lib/generated.mjs';

const source = 'src/platform/native.ts';
const output = 'tests/native/host-bridge.d.ts';
const command = 'node tools/types/native-bridge.mjs';

const text = (await readFile(resolve(root, source), 'utf8')).replaceAll('\r\n', '\n');
const declaration = /^(?:export )?interface NativeBridge [^]*?^}$/m.exec(text)?.[0];
if (!declaration) throw new Error(`Cannot find NativeBridge in ${source}`);

const relocate = (/** @type {string} */ code) =>
  code.replaceAll(/(['"])\.\.\/(?=\w)/g, '$1../../src/').replaceAll(/(['"])\.\//g, '$1../../src/platform/');

const imports = [];
for (const [, names = '', path = ''] of text.matchAll(/^import (?:type )?\{([^}]*)\} from '([^']+)';$/gm)) {
  const used = names
    .split(',')
    .map((name) => name.trim().replace(/^type /, ''))
    .filter((name) => name && new RegExp(`\\b${name}\\b`).test(declaration));
  if (used.length) imports.push(`import type { ${used.join(', ')} } from '${path}';`);
}

await writeGenerated(
  output,
  `// Generated from ${source} by ${command}. Do not edit.
${relocate(imports.join('\n'))}

${relocate(declaration.replace(/^export /, ''))}

declare global {
  /** The current proof host, with the \`inspectNative\` hook it installs for these fixtures. */
  var __ludicNative: NativeBridge &
    Required<Pick<NativeBridge, 'textCaret'>> & { inspectNative(): { layouts: number; nodes: number; surfaces: number }; testQuit?(): void; testInput?(surface: number, name: string, x: number, y: number, value: number, delay: number): boolean };
}
`,
  command,
);
