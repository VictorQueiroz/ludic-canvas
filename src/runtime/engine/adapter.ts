import { Channel, Lifecycle, Batch, Box, Geometry, Request, version as wireVersion } from './wire.ts';
import { withThreadInstance } from './instance.ts';

type Bridge = {
  memory: WebAssembly.Memory;
  lc_motion(root: number, count: number, clock: number): number;
  lc_open(version: number, required: number): number;
  lc_reserve(root: number, capacity: number): number;
  lc_commit(root: number, length: number): number;
  lc_submit(root: number, length: number): number;
  lc_read(root: number, count: number): number;
  lc_result(root: number): number;
  lc_geometry(root: number, width: number, height: number, scale: number, force: number): number;
  lc_layout(root: number, width: number, height: number, scale: number): number;
  lc_close(root: number): number;
};
const word = (n: number) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;

export function openEngine(module: WebAssembly.Module, version = 1, required = 1) {
  if (version !== 1 || !word(required) || required & ~125) return;
  const open = ({ exports }: WebAssembly.Instance) => {
    for (const name of ['lc_open', 'lc_reserve', 'lc_submit', 'lc_result', 'lc_close'])
      if (typeof exports[name] !== 'function') return;
    if (required & 4 && typeof exports.lc_commit !== 'function') return;
    if (required & 8 && typeof exports.lc_read !== 'function') return;
    if (required & 16 && typeof exports.lc_layout !== 'function') return;
    if (required & 32 && typeof exports.lc_geometry !== 'function') return;
    if (required & 64 && typeof exports.lc_motion !== 'function') return;
    const api = exports as unknown as Bridge;
    const root = api.lc_open(version, required) >>> 0;
    if (!root) return;
    return { api, root };
  };
  let result;
  try {
    result = withThreadInstance(module, open);
  } catch {
    return;
  }
  if (!result) return;
  const { api } = result;
  let { root } = result;
  let ready = false;
  let offset = 0,
    reserved = 0;
  function prepare(length: number) {
    if (!root || !word(length)) throw new Error('Invalid buffer request');
    if (length > reserved) {
      const capacity = Math.max(4096, length);
      const next = api.lc_reserve(root, capacity) >>> 0;
      if (!next) throw new Error('Engine allocation failed');
      offset = next;
      reserved = capacity;
    }
    ready = false;
  }
  return {
    motion(clock: number, commands?: Uint8Array) {
      if (!root || !(required & 64) || !Number.isFinite(clock)) throw new Error('Motion unavailable');
      const size = commands?.length ?? 0;
      if (size % Channel.size) throw new Error('Invalid channels');
      if (commands && size) {
        prepare(size);
        new Uint8Array(api.memory.buffer, offset, size).set(commands);
      }
      ready = false;
      reserved = 0;
      const result = api.lc_motion(root, size / Channel.size, clock) >>> 0;
      if (!result) throw new Error('Motion rejected');
      if (result === 1) return;
      const header = new DataView(api.memory.buffer, result, Batch.size);
      const bytes = Batch.bytes(header, 0);
      if (Batch.version(header, 0) !== wireVersion || bytes !== Batch.size + Batch.count(header, 0) * Lifecycle.size)
        throw new Error('Invalid events');
      return new DataView(new Uint8Array(api.memory.buffer, result, bytes).slice().buffer);
    },
    geometry(width: number, height: number, scale: number, force = false) {
      if (!root || !(required & 32)) throw new Error('Geometry unavailable');
      const start = api.lc_geometry(root, width, height, scale, Number(force)) >>> 0;
      if (!start) throw new Error('Geometry failed');
      const header = new DataView(api.memory.buffer, start, Geometry.size);
      const bytes = Geometry.bytes(header, 0);
      if (Geometry.version(header, 0) !== wireVersion || bytes !== Geometry.size + Box.size * Geometry.count(header, 0))
        throw new Error('Invalid geometry');
      return new DataView(new Uint8Array(api.memory.buffer, start, bytes).slice().buffer);
    },
    layout(width: number, height: number, scale: number) {
      if (!root || !(required & 16)) throw new Error('Layout unavailable');
      const nodes = api.lc_layout(root, width, height, scale);
      if (!nodes) throw new Error('Unsupported layout or missing measurement');
      return nodes;
    },
    fields(requests: readonly { id: number; key: number }[]) {
      if (!root || !(required & 8) || !requests.length) throw new Error('Invalid read');
      prepare(requests.length * Request.size);
      const input = new DataView(api.memory.buffer, offset, requests.length * Request.size);
      for (const [i, { id, key }] of requests.entries()) {
        if (!id || !word(id) || !word(key)) throw new RangeError('Invalid field');
        Request.write(input, i * Request.size, id, key);
      }
      const result = api.lc_read(root, requests.length) >>> 0;
      // A read can grow this root's scratch as well as linear memory.
      offset = result - requests.length * Request.size;
      if (!result) {
        reserved = 0;
        throw new Error('Read failed');
      }
      const header = new DataView(api.memory.buffer, result, Batch.size);
      const size = Batch.bytes(header, 0);
      if (Batch.version(header, 0) !== wireVersion || size < Batch.size) throw new Error('Invalid result');
      reserved = Math.max(reserved, requests.length * Request.size + size);
      return new Uint8Array(api.memory.buffer, result, size).slice();
    },
    commit(bytes: Uint8Array) {
      if (!root || !(required & 4) || !word(bytes.length) || !bytes.length) throw new Error('Invalid commit');
      prepare(bytes.length);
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
