import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

const module = new WebAssembly.Module(readFileSync(process.argv[2]!));
assert.deepEqual(WebAssembly.Module.imports(module), []);
const { memory, _initialize, contract } = new WebAssembly.Instance(module).exports;
assert(memory instanceof WebAssembly.Memory && memory.buffer instanceof ArrayBuffer);
assert(typeof _initialize === 'function' && typeof contract === 'function');
_initialize();
assert.equal(contract(), 0);
