// Checks the macOS host that draws with native/compositor. Build it first:
//
//   npm run native:build -- --renderer compositor
//
// It needs a logged-in macOS session and opens a small window for a few seconds.
import { spawnSync } from 'node:child_process';
import { match, strictEqual } from 'node:assert';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'vite';

const root = resolve(import.meta.dirname, '../..');
const output = join(root, 'build/native/compositor-contracts');
const binary = join(root, 'build/native/app/ludic-compositor.app/Contents/MacOS/ludic-compositor');
await mkdir(output, { recursive: true });
await build({
  configFile: false,
  root,
  logLevel: 'warn',
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: {
    alias: [
      { find: /^ludic-canvas$/, replacement: join(root, 'src/core.ts') },
      { find: /^ludic-canvas\/native$/, replacement: join(root, 'src/native.ts') },
    ],
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    target: 'es2020',
    outDir: output,
    emptyOutDir: false,
    minify: false,
    lib: {
      entry: join(root, 'tests/native/compositor-host.tsx'),
      name: 'Contract',
      formats: ['iife'],
      fileName: () => 'compositor-host.js',
    },
  },
});
for (const name of ['default-font.png', 'default-font.json'])
  await copyFile(join(root, 'assets', name), join(output, name));

/**
 * @param {string} name
 * @param {string} file
 */
async function run(name, file) {
  const result = spawnSync(binary, [file, '--test'], { encoding: 'utf8', timeout: 60000 });
  await writeFile(join(output, `${name}.log`), `${result.stdout ?? ''}${result.stderr ?? ''}`);
  if (result.error) throw result.error;
  strictEqual(result.signal, null, `${name}: the host crashed`);
  match(result.stdout, /Native host cleanup: layouts=0 nodes=0 surfaces=0/);
  return result;
}
const contract = await run('compositor-host', join(output, 'compositor-host.js'));
match(contract.stdout, /Compositor host contract passed/, contract.stdout + contract.stderr);
strictEqual(contract.status, 0, contract.stderr);
for (const [name, expected] of [
  ['host-dispose-error', /expected error after surface disposal/],
  ['host-startup-error', /expected host startup failure with live resources/],
]) {
  const result = await run(String(name), join(root, `tests/native/${String(name)}.js`));
  strictEqual(result.status, 1, `${String(name)}: expected a reported application error`);
  match(result.stderr, new RegExp(expected));
}
console.log('Compositor host: scrolling, scrollbar, text field, input and recovery passed.');
