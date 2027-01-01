import { exportsFunction, isReactor, type ReactorExports } from '../exports.ts';

const arity = {
  lc_lane_version: 0,
  lc_lane_plan: 4,
  lc_lane_place: 1,
  lc_lane_open: 1,
  lc_lane_reserve: 1,
  lc_lane_post: 3,
  lc_lane_due: 0,
  lc_lane_turn: 1,
  lc_lane_drain: 0,
  lc_lane_results: 0,
  lc_lane_close: 1,
};
type Api = ReactorExports & Record<keyof typeof arity, (...args: number[]) => number>;
export function matches(exports: WebAssembly.Exports): exports is Api {
  return isReactor(exports) && Object.entries(arity).every(([name, n]) => exportsFunction(exports, name, n));
}
export function instance(module: WebAssembly.Module) {
  if (WebAssembly.Module.imports(module).length) throw new Error('Lane module must have no imports');
  const { exports: e } = new WebAssembly.Instance(module);
  if (!matches(e) || !(e.memory.buffer instanceof ArrayBuffer)) throw new Error('Invalid lane reactor');
  e._initialize();
  if (e.lc_lane_version() !== 1) throw new Error('Unsupported lane version');
  const reserve = (size: number) => {
    const ptr = e.lc_lane_reserve(size);
    if (!ptr) throw new RangeError('Lane reservation failed');
    return ptr >>> 0;
  };
  return {
    plan: e.lc_lane_plan,
    place(counts: number[]) {
      const ptr = reserve(counts.length * 4);
      const view = new DataView(e.memory.buffer, ptr);
      counts.forEach((count, index) => view.setUint32(index * 4, count, true));
      return e.lc_lane_place(counts.length);
    },
    open: e.lc_lane_open,
    close: e.lc_lane_close,
    post(id: number, bytes: Uint8Array, now: number) {
      const ptr = reserve(bytes.length);
      new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes);
      if (!e.lc_lane_post(id, bytes.length, now)) throw new Error('Lane rejected input');
    },
    due: e.lc_lane_due,
    turn(now: number) {
      if (!e.lc_lane_turn(now)) throw new Error('Invalid lane time');
      const size = e.lc_lane_drain() >>> 0;
      const ptr = e.lc_lane_results() >>> 0;
      return new Uint8Array(e.memory.buffer, ptr, size).slice().buffer;
    },
  };
}

export function records(batch: ArrayBuffer, receive: (id: number, bytes: Uint8Array) => void) {
  const view = new DataView(batch);
  for (let pos = 0; pos < batch.byteLength;) {
    const id = view.getUint32(pos, true);
    const length = view.getUint32(pos + 4, true);
    pos += 8;
    receive(id, new Uint8Array(batch, pos, length));
    pos += Math.ceil(length / 4) * 4;
  }
}
