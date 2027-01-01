import { drive, type Request, type WorkerPort } from './worker.ts';
const port: WorkerPort = {
  post: (data, transfer) => self.postMessage(data, { transfer }),
  onmessage() {},
  onerror(error) {
    throw error;
  },
  close: () => self.close(),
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
self.onmessage = (event: MessageEvent<Request>) => port.onmessage(event.data);
self.onmessageerror = () => port.onerror(new Error('Unreadable lane input'));
