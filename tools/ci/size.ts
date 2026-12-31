#!/usr/bin/env node
// Records what each JavaScript entry point adds to an application's download,
// beside the same entry of the published package. React is left out; everything
// else an entry imports is counted. WebAssembly and font files are not JavaScript
// and are listed separately by wasm.ts.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { errorMessage, get, isObject, parseJson } from '../lib/json.ts';

async function measure(root: string): Promise<{ version: string; entries: Record<string, number> }> {
  const manifest = parseJson(readFileSync(join(root, 'package.json'), 'utf8'));
  const exports = get(manifest, 'exports');
  const entries: Record<string, number> = {};
  for (const [name, target] of Object.entries(isObject(exports) ? exports : {})) {
    const file = get(target, 'import');
    if (typeof file !== 'string') continue;
    const outDir = resolve('build/ci-size');
    await build({
      configFile: false,
      root,
      logLevel: 'silent',
      publicDir: false,
      define: { 'process.env.NODE_ENV': '"production"' },
      build: {
        outDir,
        emptyOutDir: true,
        target: 'es2023',
        assetsInlineLimit: 0,
        modulePreload: false,
        rolldownOptions: {
          input: join(root, file),
          // Keep the entry's exports; without them nothing it offers is used.
          preserveEntrySignatures: 'strict',
          external: /^react(\/|$)/,
          output: { entryFileNames: 'entry.js', codeSplitting: false },
        },
      },
    });
    entries[name.replace('.', 'ludic-canvas')] = gzipSync(readFileSync(join(outDir, 'entry.js'))).length;
  }
  if (!Object.keys(entries).length) throw new Error(`${root} has no JavaScript entry points`);
  return { version: String(get(manifest, 'version')), entries };
}

const current = await measure(resolve('.'));
let published: Awaited<ReturnType<typeof measure>> | undefined;
// Inside the checkout, so the unpacked package finds its dependency.
const folder = resolve('build/ci-published');
try {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  execFileSync('npm', ['pack', 'ludic-canvas@latest', '--silent', '--pack-destination', folder], { stdio: 'pipe' });
  const archive = execFileSync('ls', [folder], { encoding: 'utf8' }).trim();
  execFileSync('tar', ['-xzf', join(folder, archive), '-C', folder]);
  if (!existsSync(join(folder, 'package/package.json'))) throw new Error('The published archive has no package');
  published = await measure(join(folder, 'package'));
} catch (error) {
  // The registry is not under test: the current sizes stand without a comparison.
  console.log(`No published package to compare with: ${errorMessage(error)}`);
}
const result = {
  published: published?.version,
  entries: Object.entries(current.entries).map(([name, gzip]) => ({ name, gzip, before: published?.entries[name] })),
};
mkdirSync('build/ci', { recursive: true });
writeFileSync('build/ci/size.json', JSON.stringify(result));
console.table(result.entries);
