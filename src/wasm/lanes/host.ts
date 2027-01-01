import { instance, records } from './module.ts';
import { drive, type Port, type Schedule, type WorkerPort } from './worker.ts';

export interface Options {
  module: WebAssembly.Module;
  spawn?: () => Port;
  hardware: number;
  lanes: 'automatic' | 'inline' | number;
  now: () => number;
  schedule: Schedule;
  limit?: number;
  onMessage: (id: number, bytes: Uint8Array, now: number) => void;
  onError: (error: Error) => void;
}

function local(options: Options): Port {
  const worker: WorkerPort = {
    post: (data) => port.onmessage(data),
    onmessage() {},
    onerror: (error) => port.onerror(error),
    close() {},
  };
  const port: Port = {
    post: (data) => worker.onmessage(data),
    onmessage() {},
    onerror: options.onError,
    close: drive(worker, options.now, options.schedule),
  };
  return port;
}
interface Slot {
  port: Port;
  ids: Map<number, number>;
  next: number;
}
export function createLanes(options: Options) {
  const { module, spawn, lanes, hardware, limit = 1048576 } = options;
  const policy = instance(module);
  const count = policy.plan(
    hardware,
    spawn ? 1 : 0,
    lanes === 'automatic' ? 0 : lanes === 'inline' ? 1 : 2,
    typeof lanes === 'number' ? lanes : 0,
  );
  if (count < 0 || count > 262144 || !Number.isSafeInteger(limit) || limit < 0 || limit > 1048576)
    throw new RangeError('Invalid lane options');
  const slots: Slot[] = [];
  const live = new Map<number, { slot: Slot; localId: number; waiting: number }>();
  let next = 1;
  const closing: Promise<number>[] = [];
  function close(slot: Slot) {
    const index = slots.indexOf(slot);
    if (index < 0) return;
    slots.splice(index, 1);
    for (const id of slot.ids.values()) live.delete(id);
    slot.ids.clear();
    const pending = slot.port.close();
    if (pending) closing.push(pending);
  }
  function fail(slot: Slot, error: Error) {
    if (!slots.includes(slot)) return;
    close(slot);
    options.onError(error);
  }
  function send(slot: Slot, ...args: Parameters<Port['post']>) {
    try {
      slot.port.post(...args);
      return slots.includes(slot);
    } catch (error) {
      fail(slot, error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }
  for (let i = 0; i < Math.max(count, 1); ++i) {
    let port: Port;
    try {
      port = count && spawn ? spawn() : local(options);
    } catch (error) {
      options.onError(error instanceof Error ? error : new Error(String(error)));
      continue;
    }
    const slot: Slot = { port, ids: new Map(), next: 1 };
    slots.push(slot);
    port.onerror = (error) => fail(slot, error);
    port.onmessage = ({ batch, credits, now }) => {
      for (const [key, cost] of credits) {
        const route = live.get(slot.ids.get(key) ?? 0);
        if (route) route.waiting -= cost;
      }
      records(batch, (key, bytes) => {
        const id = slot.ids.get(key);
        if (id) options.onMessage(id, bytes, now);
      });
    };
    send(slot, { module, origin: port.origin ?? 0 }, []);
  }
  return {
    start(kind: number) {
      if (kind !== 0 || next > 0xffffffff || !slots.length) return 0;
      const slot = slots[policy.place(slots.map((s) => s.ids.size))];
      if (!slot) return 0;
      const localId = slot.next++;
      if (!send(slot, { id: localId, kind }, [])) return 0;
      const id = next++;
      slot.ids.set(localId, id);
      live.set(id, { slot, localId, waiting: 0 });
      return id;
    },
    post(id: number, bytes: Uint8Array) {
      const route = live.get(id);
      const cost = Math.max(1, bytes.length);
      if (!route || cost > limit - route.waiting) return false;
      route.waiting += cost;
      const copy = new Uint8Array(bytes).buffer;
      return send(route.slot, { id: route.localId, bytes: copy }, [copy]);
    },
    stop(id: number) {
      const route = live.get(id);
      if (!route) return;
      live.delete(id);
      route.slot.ids.delete(route.localId);
      send(route.slot, { id: route.localId }, []);
    },
    async destroy() {
      for (const slot of [...slots]) close(slot);
      await Promise.all(closing);
    },
  };
}
