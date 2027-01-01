import { instance } from './module.ts';

export type Request =
  | { module: WebAssembly.Module; origin: number }
  | { id: number; kind: number }
  | { id: number; bytes: ArrayBuffer }
  | { id: number };
export type Reply = { batch: ArrayBuffer; credits: [number, number][]; now: number };
export interface Port<In = Reply, Out = Request> {
  origin?: number;
  post(data: Out, transfer: ArrayBuffer[]): void;
  onmessage: (data: In) => void;
  onerror: (error: Error) => void;
  close(): void | Promise<number>;
}
export type WorkerPort = Port<Request, Reply>;
export type Schedule = (callback: () => void, delayMs: number) => () => void;

export function drive(port: WorkerPort, clock: () => number, schedule: Schedule, origin = 0) {
  let lane: ReturnType<typeof instance> | undefined;
  let offset = 0;
  const now = () => clock() + offset;
  let cancel: (() => void) | undefined;
  let queued = false;
  const credits = new Map<number, number>();
  function arm() {
    cancel?.();
    const due = lane?.due() ?? -1;
    if (queued || due >= 0) {
      const delay = queued ? 0 : Math.max(0, Math.ceil((due - now()) / 1000));
      cancel = schedule(turn, Math.min(delay, 2147483647));
    }
  }
  function turn() {
    if (!lane) return;
    queued = false;
    const time = now();
    let batch: ArrayBuffer;
    try {
      batch = lane.turn(time);
    } catch (error) {
      // A timer runs this, so nobody else can catch it.
      port.onerror(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const reply = { batch, credits: [...credits], now: time };
    credits.clear();
    arm();
    port.post(reply, [batch]);
  }
  port.onmessage = (data) => {
    if ('module' in data) {
      lane = instance(data.module);
      offset = Math.round((origin - data.origin) * 1000);
      return;
    }
    if (!lane) throw new Error('Lane not initialized');
    if ('kind' in data) {
      if (lane.open(data.kind) !== data.id) throw new Error('Lane open failed');
    } else if ('bytes' in data) {
      lane.post(data.id, new Uint8Array(data.bytes), now());
      credits.set(data.id, (credits.get(data.id) ?? 0) + Math.max(1, data.bytes.byteLength));
      if (!queued) {
        queued = true;
        arm();
      }
    } else {
      lane.close(data.id);
      credits.delete(data.id);
      if (!queued) arm();
    }
  };
  return () => {
    cancel?.();
    lane = undefined;
  };
}
