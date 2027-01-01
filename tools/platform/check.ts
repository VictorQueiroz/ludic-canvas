#!/usr/bin/env node
// Builds native/platform and runs its contracts on this machine.
//
//   npm run platform:test                  optimized, natively and as WebAssembly in Node.js
//   npm run platform:test -- --sanitize    also with the address, undefined and thread sanitizers
//   npm run platform:test -- --native      without WebAssembly, which needs the WASI SDK
//
// CXX selects the compiler, which must be Clang. tests/browser/lanes.spec.ts runs the module this builds.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { wasmToolchain } from '../cpp/wasi.ts';

const root = resolve(import.meta.dirname, '../..');
const run = (command: string, ...args: string[]) => execFileSync(command, args, { cwd: root, stdio: 'inherit' });
// Visual Studio's generator would choose Microsoft's compiler.
const generator = process.platform === 'win32' ? ['-G', 'Ninja'] : [];
function build(name: string, type: string, ...args: string[]) {
  const dir = 'build/platform/' + name;
  run('cmake', '--fresh', '-S', 'native/platform', '-B', dir, '-DCMAKE_BUILD_TYPE=' + type, ...args, ...generator);
  run('cmake', '--build', dir, '--parallel', '4');
  if (name !== 'wasm') run('ctest', '--test-dir', dir, '--output-on-failure', '--no-tests=error');
}
const compiler = '-DCMAKE_CXX_COMPILER=' + (process.env.CXX ?? 'clang++');
build('release', 'Release', compiler);
if (process.argv.includes('--sanitize')) {
  for (const sanitizer of ['address,undefined', 'thread'])
    build(
      sanitizer.split(',')[0],
      'RelWithDebInfo',
      compiler,
      '-DCMAKE_CXX_FLAGS=-fno-omit-frame-pointer -fno-sanitize-recover=all -fsanitize=' + sanitizer,
    );
}
if (!process.argv.includes('--native')) wasm();

function wasm() {
  const toolchain = wasmToolchain('wasm32-wasip1.cmake');
  if (!toolchain) throw new Error('Missing WASI toolchain');
  build('wasm', 'MinSizeRel', '-DCMAKE_TOOLCHAIN_FILE=' + toolchain.file);
  const file = resolve(root, 'build/platform/wasm/lanes.wasm');
  const bytes = readFileSync(file);
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(bytes)), []);
  console.log('lanes.wasm:', bytes.length, 'bytes, no imports');
  process.env.LUDIC_LANES_WASM = file;
  run(process.execPath, 'node_modules/vitest/vitest.mjs', 'run', 'tests/lanes/lanes.test.ts');
}
