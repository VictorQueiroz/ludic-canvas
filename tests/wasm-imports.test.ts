import { readdirSync, readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { webgl } from '../src/browser/compositor/webgl.ts';
import { compositorImports, engineImports, layoutImports } from '../src/wasm/imports.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { compile, startNow } from '../src/wasm/load.ts';
import { isReactor } from '../src/wasm/exports.ts';
import { fake } from './support/narrow.ts';

const packaged = (name: string) => new WebAssembly.Module(readFileSync(`assets/${name}.wasm`));
const flat = (list: Readonly<Record<string, readonly string[]>>) =>
  Object.entries(list)
    .flatMap(([module, names]) => names.map((name) => `${module}.${name}`))
    .sort();

it.each([
  ['layout', layoutImports],
  ['engine', engineImports],
  ['compositor', compositorImports],
] as const)('%s.wasm imports what is declared, and nothing else', (name, list) => {
  const imports = WebAssembly.Module.imports(packaged(name));
  expect(imports.every(({ kind }) => kind === 'function')).toBe(true);
  expect(imports.map((entry) => `${entry.module}.${entry.name}`).sort()).toEqual(flat(list));
});

it('covers every packaged module that runs in an application', () => {
  // fontgen.wasm is the command line's. Node.js gives it a whole WASI.
  expect(readdirSync('assets').filter((file) => file.endsWith('.wasm'))).toEqual([
    ...['compositor.wasm', 'engine.wasm', 'fontgen.wasm', 'layout.wasm'],
  ]);
});

it('the WebGL adapter supplies exactly the declared functions', () => {
  const { calls } = webgl(fake<WebGL2RenderingContext>('WebGL', {}), () => new WebAssembly.Memory({ initial: 1 }));
  expect(Object.keys(calls).sort()).toEqual([...compositorImports.gl].sort());
});

it('one loader compiles and starts modules', () => {
  const users = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => file.endsWith('.ts') || file.endsWith('.tsx'))
    .filter((file) =>
      /^(?!\s*(?:\/\/|\*)).*WebAssembly\.(?:compile|instantiate|Instance\()/m.test(readFileSync(`src/${file}`, 'utf8')),
    );
  expect(users).toEqual(['wasm/load.ts']);
});

it('refuses a module with other exports before running it', () => {
  // An empty module: the header alone.
  const empty = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
  expect(() => startNow(empty, isReactor)).toThrow('Unsupported WebAssembly module');
});

it('refuses an initializer that takes arguments', () => {
  const bytes = [
    ...[0, 97, 115, 109, 1, 0, 0, 0],
    // One type, (i64) -> (), and one function of that type.
    ...[1, 5, 1, 96, 1, 126, 0],
    ...[3, 2, 1, 0],
    // One page of memory.
    ...[5, 3, 1, 0, 1],
    // Exports "memory" and "_initialize".
    ...[7, 24, 2, 6, ...Buffer.from('memory'), 2, 0, 11, ...Buffer.from('_initialize'), 0, 0],
    // An empty body.
    ...[10, 4, 1, 2, 0, 11],
  ];
  const module = new WebAssembly.Module(Uint8Array.from(bytes));
  expect(() => startNow(module, isReactor)).toThrow('Unsupported WebAssembly module');
});

it('a cancelled load rejects before it compiles bytes or runs constructors', async () => {
  const reason = new Error('cancelled');
  const signal = AbortSignal.abort(reason);
  const bytes = readFileSync('assets/layout.wasm');
  await expect(compile(bytes, { signal })).rejects.toBe(reason);

  const module = packaged('layout');
  const real = await WebAssembly.instantiate(module, { env: { lc_log() {}, lcl_measure() {} } });
  const _initialize = vi.fn();
  const started = { module, instance: real, exports: { ...real.exports, _initialize } };
  const instantiate = vi.spyOn(WebAssembly, 'instantiate').mockResolvedValue(started);
  try {
    await expect(YogaLayout.load(module, { signal })).rejects.toBe(reason);
    expect(instantiate).toHaveBeenCalledOnce();
    expect(_initialize).not.toHaveBeenCalled();
  } finally {
    instantiate.mockRestore();
  }
});
