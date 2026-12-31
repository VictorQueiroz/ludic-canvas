#!/usr/bin/env node
// Records the size of each packaged WebAssembly module and how long this runtime takes to compile it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const base =
  process.env.BASE &&
  execFileSync('git', ['rev-parse', '--verify', '--end-of-options', `${process.env.BASE}^{commit}`], {
    encoding: 'utf8',
  }).trim();

function before(file: string): number | undefined {
  if (!base) return undefined;
  try {
    return Number(
      execFileSync('git', ['cat-file', '-s', `${base}:${file}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    );
  } catch {
    return undefined; // Added by this change.
  }
}

const modules = [];
for (const name of readdirSync('assets')
  .filter((file) => file.endsWith('.wasm'))
  .sort()) {
  const bytes = readFileSync(`assets/${name}`);
  const times = [];
  for (let run = 0; run < 9; run++) {
    const start = performance.now();
    await WebAssembly.compile(bytes);
    times.push(performance.now() - start);
  }
  const compile = times.sort((a, b) => a - b)[4];
  modules.push({ name, bytes: bytes.length, gzip: gzipSync(bytes).length, before: before(`assets/${name}`), compile });
}
const result = { runtime: `Node.js ${process.versions.node} (V8 ${process.versions.v8})`, modules };
mkdirSync('build/ci', { recursive: true });
writeFileSync('build/ci/wasm.json', JSON.stringify(result));
console.log(result.runtime);
console.table(modules);
