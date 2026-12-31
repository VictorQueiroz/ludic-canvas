import { channelProbe } from './channel-probe.ts';
import { geometryProbe } from './geometry-probe.ts';
import { Mutations } from '../../src/runtime/engine/mutations.ts';
import { Batch, Record } from '../../src/runtime/engine/wire.ts';
import { interop } from './interop.ts';
import { openEngine } from './adapter.ts';
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { isMainThread, Worker, workerData } from 'node:worker_threads';
import { threadInstance } from './instance.ts';

const module = isMainThread ? new WebAssembly.Module(readFileSync(process.argv[2]!)) : workerData;
assert.deepEqual(WebAssembly.Module.imports(module), []);
const instance = threadInstance(module);
const { lc_open, lc_close, memory, contract } = instance.exports;
assert(typeof lc_open === 'function' && typeof lc_close === 'function' && typeof contract === 'function');
assert(memory instanceof WebAssembly.Memory);
assert.equal(lc_open(2, 1), 0);
assert.equal(lc_open(1, 2), 0);
assert.equal(openEngine(module, 2), undefined);
assert.equal(openEngine(module, 1, 2), undefined);
assert.equal(lc_open(1, 1), 1);
assert.equal(lc_close(1), 0);
assert.equal(contract(), 0);
interop(instance.exports);
const a = openEngine(module)!;
assert.equal(threadInstance(module), instance);
const b = openEngine(module)!;
assert.throws(() => a.submit(7, 3));
assert.throws(() => a.read(() => {}));
a.submit(0xfedcba98);
const initial = memory.buffer;
b.submit(17, initial.byteLength + 65536);
assert.notEqual(memory.buffer, initial);
a.read((value) => assert.equal(value, 0xfedcba98));
b.read((value) => assert.equal(value, 17));
a.dispose();
a.dispose();
assert.throws(() => a.submit(9));
assert.throws(() => a.read(() => {}));
if (isMainThread) {
  // A new worker receives the same compiled module but must start at root one.
  const worker = new Worker(new URL(import.meta.url), { workerData: module });
  await new Promise<void>((resolve, reject) => {
    worker.once('error', reject);
    worker.once('exit', (code) => (code ? reject(new Error('Worker failed')) : resolve()));
  });
}
b.read((value) => assert.equal(value, 17));
b.dispose();

const reader = openEngine(module, 1, 12)!;
const writer = new Mutations();
writer.create(1, 'text');
writer.text(1, 'x'.repeat(5000));
reader.commit(writer.finish());
const keys = Array.from({ length: 3 }, () => ({ id: 1, key: 0 }));
const data = reader.fields(keys);
assert.equal(data.length, Batch.size + 3 * (Record.size + 10000));
writer.reset();
writer.remove(1);
reader.commit(writer.finish());
assert.equal(reader.fields(keys).length, Batch.size);
reader.dispose();
assert.throws(() => reader.fields(keys));
assert.equal(data.at(-2), 120);
if (isMainThread) {
  const trace = geometryProbe(module);
  assert.deepEqual(
    trace.map((sample) => sample.changed),
    [513, 0, 0, 1, 1, 1, 1, 1, 2],
  );
  assert.deepEqual(
    trace.map((sample) => sample.passes),
    [1, 1, 1, 2, 3, 4, 5, 6, 7],
  );
  console.log('geometry:', trace);
}

await channelProbe(module);
