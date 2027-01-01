import { parentPort } from 'node:worker_threads';
import { drive, type Request, type WorkerPort } from './worker.ts';
if (!parentPort) throw new Error('Expected a lane worker');
const parent = parentPort;
const port: WorkerPort = {
  post: (data, transfer) => parent.postMessage(data, transfer),
  onmessage() {},
  onerror(error) {
    throw error;
  },
  close: () => parent.close(),
};
drive(
  port,
  () => Math.round(performance.now() * 1000),
  (callback, delay) => {
    const timer = setTimeout(callback, delay);
    return () => clearTimeout(timer);
  },
  performance.timeOrigin,
);
parent.on('message', (data: Request) => port.onmessage(data));
parent.on('messageerror', (error) => port.onerror(error));
