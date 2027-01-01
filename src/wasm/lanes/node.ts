import { Worker } from 'node:worker_threads';
import type { Port, Reply } from './worker.ts';
export function spawn(): Port {
  const worker = new Worker(new URL('./node-worker.ts', import.meta.url));
  const port: Port = {
    origin: performance.timeOrigin,
    post: (data, transfer) => worker.postMessage(data, transfer),
    onmessage() {},
    onerror() {},
    close: () => worker.terminate(),
  };
  worker.on('message', (data: Reply) => port.onmessage(data));
  worker.on('messageerror', (error) => port.onerror(error));
  worker.on('error', (error) => port.onerror(error instanceof Error ? error : new Error(String(error))));
  worker.on('exit', (code) => port.onerror(new Error('Lane exited: ' + code)));
  return port;
}
