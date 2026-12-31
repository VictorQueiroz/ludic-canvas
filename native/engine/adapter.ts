import { threadInstance } from './instance.ts';

type Bridge = {
  memory: WebAssembly.Memory;
  lc_open(version: number, required: number): number;
  lc_reserve(root: number, capacity: number): number;
  lc_commit(root: number, length: number): number;
  lc_submit(root: number, length: number): number;
  lc_result(root: number): number;
  lc_close(root: number): number;
};
const word = (n: number) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;

export function openEngine(module: WebAssembly.Module, version = 1, required = 1) {
  if (version !== 1 || !word(required) || required & ~5) return;
  let api: Bridge;
  let root: number;
  try {
    const exports = threadInstance(module).exports;
    for (const name of ['lc_open', 'lc_reserve', 'lc_submit', 'lc_result', 'lc_close'])
      if (typeof exports[name] !== 'function') return;
    if (required & 4 && typeof exports.lc_commit !== 'function') return;
    api = exports as unknown as Bridge;
    root = api.lc_open(version, required) >>> 0;
    if (!root) return;
  } catch {
    // No commit has been submitted. The caller can still use TypeScript.
    return;
  }
  let ready = false;
  let offset = 0,
    reserved = 0;
  return {
    commit(bytes: Uint8Array) {
      if (!root || !(required & 4) || !word(bytes.length) || !bytes.length) throw new Error('Invalid commit');
      if (bytes.length > reserved) {
        const capacity = Math.max(4096, bytes.length);
        const next = api.lc_reserve(root, capacity) >>> 0;
        if (!next) throw new Error('Engine allocation failed');
        offset = next;
        reserved = capacity;
      }
      ready = false;
      new Uint8Array(api.memory.buffer, offset, bytes.length).set(bytes);
      const status = api.lc_commit(root, bytes.length);
      if (status) throw new Error('Engine commit rejected: ' + status);
    },
    submit(value: number, capacity = 4) {
      if (!root || !word(value) || !word(capacity) || capacity < 4) throw new RangeError('Invalid probe');
      reserved = 0;
      const offset = api.lc_reserve(root, capacity) >>> 0;
      if (!offset) throw new Error('Engine allocation failed');
      ready = false;
      new DataView(api.memory.buffer, offset, 4).setUint32(0, value, true);
      const status = api.lc_submit(root, 4);
      if (status) throw new Error('Engine submission failed: ' + status);
      ready = true;
    },
    read(receive: (value: number) => void) {
      if (!ready) throw new Error('No engine result');
      const offset = api.lc_result(root) >>> 0;
      if (!offset) throw new Error('Invalid result');
      receive(new DataView(api.memory.buffer, offset, 4).getUint32(0, true));
    },
    dispose() {
      if (root) api.lc_close(root);
      ready = false;
      root = 0;
    },
  };
}
