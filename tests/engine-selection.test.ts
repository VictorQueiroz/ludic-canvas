import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { prepareEngine } from '../src/engine.ts';

it('does not publish an incompatible reactor, or replace a working one after a failed retry', async () => {
  const bytes = readFileSync('assets/engine.wasm');
  const wrong = Buffer.from(bytes);
  const offset = wrong.indexOf('lc_geometry');
  expect(offset).toBeGreaterThan(0);
  wrong.write('xx_geometry', offset);
  const load = () => WebAssembly.compile(wrong);
  expect((await prepareEngine(load)).mode).toBe('typescript');
  const module = await WebAssembly.compile(bytes);
  expect((await prepareEngine(async () => module)).mode).toBe('wasm-mirror');
  expect((await prepareEngine(load)).mode).toBe('typescript');
  expect((await prepareEngine(async () => module)).mode).toBe('wasm-mirror');
});
