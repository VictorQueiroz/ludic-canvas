// A bounded-lifetime worker keeps synchronous WASI execution off the CLI thread.
import { parentPort, workerData } from 'node:worker_threads';
import { openSync, closeSync } from 'node:fs';
import { WASI } from 'node:wasi';
import { isArray, isObject } from './json.mjs';

/** @typedef {{ work: string; args: string[]; module: WebAssembly.Module }} CompilerJob */

/**
 * @param {unknown} value
 * @returns {value is CompilerJob}
 */
const isCompilerJob = (value) =>
  isObject(value) &&
  typeof value.work === 'string' &&
  isArray(value.args) &&
  value.args.every((argument) => typeof argument === 'string') &&
  value.module instanceof WebAssembly.Module;

if (!parentPort || !isCompilerJob(workerData)) throw new Error('Font worker requires a compiler job');
const { work, args, module } = workerData;
const stderr = openSync(`${work}/stderr.txt`, 'w');
try {
  const wasi = new WASI({ version: 'preview1', returnOnExit: true, args, preopens: { '/work': work }, stderr });
  // @types/node declares this return value as a bare `object`.
  const imports = /** @type {WebAssembly.Imports} */ (wasi.getImportObject());
  const instance = await WebAssembly.instantiate(module, imports);
  const code = wasi.start(instance);
  closeSync(stderr);
  parentPort.postMessage(code);
} catch (error) {
  closeSync(stderr);
  throw error;
}
