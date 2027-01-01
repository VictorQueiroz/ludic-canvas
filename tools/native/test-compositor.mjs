// Checks the macOS host that draws with native/compositor. Build it first:
//
//   npm run native:build -- --renderer compositor
//
// It needs a logged-in macOS session and opens a small window for a few seconds.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { match, ok, strictEqual } from 'node:assert';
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
  const host = spawn(binary, [file, '--test'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const result = { stdout: '', stderr: '' };
  host.stdout.setEncoding('utf8').on('data', (/** @type {string} */ text) => (result.stdout += text));
  host.stderr.setEncoding('utf8').on('data', (/** @type {string} */ text) => (result.stderr += text));
  let stuck = false;
  const limit = setTimeout(() => {
    stuck = true;
    // What every thread waits for, which the log of a stuck host does not tell.
    spawnSync('sample', [String(host.pid), '1', '-file', join(output, `${name}-stuck.log`)], { timeout: 30000 });
    host.kill('SIGKILL');
  }, 60000);
  await once(host, 'close');
  clearTimeout(limit);
  await writeFile(join(output, `${name}.log`), result.stdout + result.stderr);
  ok(!stuck, `${name}: the host did not end. ${name}-stuck.log has its threads.\n${result.stdout}${result.stderr}`);
  strictEqual(host.signalCode, null, `${name}: the host crashed`);
  match(result.stdout, /Native host cleanup: layouts=0 nodes=0 surfaces=0/);
  return { ...result, status: host.exitCode };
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
