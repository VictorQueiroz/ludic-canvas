// Builds the mailbox natively and for WebAssembly, and runs both across threads.
//
//   LLVM=/path/to/llvm WASI_LIBC=/path/to/sysroot WASI_LIBCXX=/path/to/sysroot node check.ts
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const frames = 20000;
interface Work {
  module: WebAssembly.Module;
  memory: WebAssembly.Memory;
  stack: number;
}
interface Result {
  drawn: number;
  valid: boolean;
}
type Exports = {
  frame_input(): number;
  frame_publish(id: number, length: number): number;
  frame_wait(): number;
  __stack_pointer: WebAssembly.Global<'i32'>;
};
const instantiate = (module: WebAssembly.Module, memory: WebAssembly.Memory) =>
  new WebAssembly.Instance(module, { env: { memory } }).exports as Exports;

if (!isMainThread) {
  const { module, memory, stack } = workerData as Work;
  const exports = instantiate(module, memory);
  exports.__stack_pointer.value = stack;
  let drawn = 0;
  let valid = true;
  for (let last = 0; last < frames; drawn++) {
    const id = exports.frame_wait();
    valid &&= id > last;
    if (!valid) break;
    last = id;
  }
  parentPort?.postMessage({ drawn, valid } satisfies Result);
} else {
  const here = import.meta.dirname;
  const out = resolve(here, '../../../../build/threading-executor');
  mkdirSync(out, { recursive: true });
  const clang = join(process.env.LLVM ?? '/opt/homebrew/opt/llvm', 'bin/clang++');
  const strict = ['-std=c++23', '-Wall', '-Wextra', '-pedantic', '-Werror'];
  const run = (command: string, args: string[]) => execFileSync(command, args, { stdio: 'inherit' });
  for (const [name, flags] of Object.entries({ native: ['-O2'], tsan: ['-O1', '-g', '-fsanitize=thread'] })) {
    run(clang, [...strict, ...flags, join(here, 'native.cpp'), '-o', join(out, name)]);
    process.stdout.write(`${name}: `);
    run(join(out, name), []);
  }
  const target = 'wasm32-wasip1-threads';
  const libcxx = process.env.WASI_LIBCXX ?? '/opt/homebrew/opt/wasi-runtimes/share/wasi-sysroot';
  const wasm = join(out, 'mailbox.wasm');
  const exported = ['frame_input', 'frame_publish', 'frame_wait', '__stack_pointer', '__heap_base'];
  run(clang, [
    ...strict,
    `--target=${target}`,
    `--sysroot=${process.env.WASI_LIBC ?? '/opt/homebrew/opt/wasi-libc/share/wasi-sysroot'}`,
    ...['-nostdinc++', '-isystem', join(libcxx, 'include', target, 'c++/v1')],
    ...['-Os', '-matomics', '-mbulk-memory', '-mmutable-globals', '-fno-exceptions', '-nostdlib', '-nostartfiles'],
    join(here, 'wasm.cpp'),
    '-Wl,--no-entry,--shared-memory,--import-memory,--max-memory=16777216,--gc-sections,--strip-all',
    `-Wl,${exported.map((name) => `--export=${name}`).join(',')}`,
    '-o',
    wasm,
  ]);
  const bytes = readFileSync(wasm);
  const module = new WebAssembly.Module(bytes);
  const memory = new WebAssembly.Memory({ initial: 32, maximum: 256, shared: true });
  const exports = instantiate(module, memory);
  // Each thread needs a stack of its own.
  const stack = (memory.grow(1) + 1) * 65536;
  const worker = new Worker(new URL(import.meta.url), { workerData: { module, memory, stack } });
  const result = new Promise<Result>((done, fail) => worker.once('message', done).once('error', fail));
  const input = new Float32Array(memory.buffer, exports.frame_input(), 48000);
  let total = 0;
  for (let id = 1; id <= frames; id++) {
    input.fill(id);
    const start = performance.now();
    exports.frame_publish(id, input.length);
    total += performance.now() - start;
  }
  const { drawn, valid } = await result;
  console.log(
    `wasm: valid ${String(valid)}, drawn ${drawn} of ${frames}, publish ${((total / frames) * 1000).toFixed(2)} us`,
  );
  console.log(`wasm: ${bytes.length} bytes, ${gzipSync(bytes, { level: 9 }).length} gzip`);
  if (!valid) process.exitCode = 1;
}
