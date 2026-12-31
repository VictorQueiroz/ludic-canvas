// Builds the compositor for WebAssembly and for this machine from the same sources.
//
//   LLVM=/path/to/llvm WASI_LIBC=/path/to/sysroot WASI_LIBCXX=/path/to/sysroot node build.ts [native|wasm]
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { UiBatch } from '../../../../src/gfx/batch.ts';

const here = import.meta.dirname;
const root = resolve(here, '../../../..');
export const out = resolve(root, 'build/threading-compositor');
const engine = resolve(root, 'native/engine');
const clang = process.env.LLVM ? join(process.env.LLVM, 'bin/clang++') : '/opt/homebrew/opt/llvm/bin/clang++';
const strict = ['-std=c++23', '-Wall', '-Wextra', '-pedantic', '-Werror', '-ffp-contract=off', '-I', engine];
const sources = [
  join(here, 'compositor.cpp'),
  ...['sample.cpp', 'curves.cpp', 'spring.cpp'].map((name) => join(engine, 'motion', name)),
];
const run = (command: string, args: string[]) => execFileSync(command, args, { stdio: 'inherit' });

/** The shipped renderer's shaders, as it hands them to WebGL. */
function shaders() {
  const found: string[] = [];
  const calls: Record<string, unknown> = {
    shaderSource: (_shader: unknown, source: string) => found.push(source),
    getShaderPrecisionFormat: () => ({ precision: 23 }),
    getExtension: () => null,
    getActiveUniform: () => null,
    getActiveAttrib: () => null,
    // Linked, with no attributes or uniforms to look up.
    getProgramParameter: (_program: unknown, name: unknown) => (name === 'linked' ? 1 : 0),
    getShaderParameter: () => 1,
  };
  const constants: Record<string, unknown> = { LINK_STATUS: 'linked' };
  const recorder = new Proxy(
    {},
    { get: (_target, name) => calls[String(name)] ?? constants[String(name)] ?? (() => ({})) },
  );
  Reflect.construct(UiBatch, [recorder]);
  const [vertex, fragment] = found;
  if (!vertex || !fragment) throw new Error('The batch did not compile two shaders');
  return { vertex, fragment };
}

export function buildWasm() {
  // A module built elsewhere, for machines without the WebAssembly toolchain.
  if (process.env.COMPOSITOR_WASM) return resolve(process.env.COMPOSITOR_WASM);
  const target = 'wasm32-wasip1';
  const brew = '/opt/homebrew/opt';
  const libcxx = process.env.WASI_LIBCXX ?? `${brew}/wasi-runtimes/share/wasi-sysroot`;
  const libc = process.env.WASI_LIBC ?? `${brew}/wasi-libc/share/wasi-sysroot`;
  const wasm = join(out, 'compositor.wasm');
  const names =
    'text_buffer initialize frame_buffer commit animate assign scrollable scroll_by fling advance draw presented quads draws skipped';
  run(clang, [
    ...strict,
    ...[`--target=${target}`, `--sysroot=${libc}`, '-nostdinc++'],
    ...['-isystem', join(libcxx, 'include', target, 'c++/v1'), '-L', join(libcxx, 'lib', target)],
    ...['-Os', '-flto', '-fno-exceptions', '-fno-rtti', '-mbulk-memory', '-mexec-model=reactor', '--no-wasm-opt'],
    ...sources,
    join(here, 'wasm.cpp'),
    // As the engine's own module: a trap without the text formatting runtime.
    join(engine, 'diagnostics.cpp'),
    '-Wl,--wrap=_ZSt9terminatev',
    `-Wl,--strip-all,--gc-sections,${names
      .split(' ')
      .map((name) => `--export=${name}`)
      .join(',')}`,
    ...['-o', wasm],
  ]);
  return wasm;
}

export function buildNative() {
  const binary = join(out, process.platform === 'win32' ? 'compositor.exe' : 'compositor');
  run(clang, [
    ...strict,
    '-O2',
    ...sources,
    join(here, 'native.cpp'),
    ...(process.platform === 'linux' ? ['-pthread', '-ldl'] : []),
    // Microsoft's library insists on a newer Clang than CI's machines carry.
    ...(process.platform === 'win32' ? ['-D_ALLOW_COMPILER_AND_STL_VERSION_MISMATCH'] : []),
    ...['-o', binary],
  ]);
  return binary;
}

export function writeShaders() {
  mkdirSync(out, { recursive: true });
  const { vertex, fragment } = shaders();
  writeFileSync(join(out, 'vertex.glsl'), vertex);
  writeFileSync(join(out, 'fragment.glsl'), fragment);
}

if (import.meta.main) {
  writeShaders();
  const only = process.argv[2];
  if (only !== 'native') console.log(buildWasm());
  if (only !== 'wasm') console.log(buildNative());
}
