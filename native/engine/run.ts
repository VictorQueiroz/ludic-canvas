import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { isMainThread, Worker, workerData } from 'node:worker_threads';
import { threadInstance } from './instance.ts';

const module = isMainThread ? new WebAssembly.Module(readFileSync(process.argv[2]!)) : workerData;
assert.deepEqual(WebAssembly.Module.imports(module), []);
const instance = threadInstance(module);
const { create, destroy, contract } = instance.exports;
assert(typeof create === 'function' && typeof destroy === 'function' && typeof contract === 'function');
assert.equal(contract(), 0);
const a = create();
assert.equal(a, 1);
assert.equal(threadInstance(module), instance);
const b = create();
assert.equal(b, 2);
assert.equal(destroy(a), 1);
assert.equal(destroy(a), 0);
if (isMainThread) {
  // A new worker receives the same compiled module but must start at root one.
  const worker = new Worker(new URL(import.meta.url), { workerData: module });
  await new Promise<void>((resolve, reject) => {
    worker.once('error', reject);
    worker.once('exit', (code) => (code ? reject(new Error('Worker failed')) : resolve()));
  });
}
assert.equal(destroy(b), 1);
