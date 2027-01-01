import type { Port, Reply } from './worker.ts';
export function spawn(): Port {
  const worker = new Worker(new URL('./browser-worker.ts', import.meta.url), { type: 'module' });
  const port: Port = {
    origin: performance.timeOrigin,
    post: (data, transfer) => worker.postMessage(data, transfer),
    onmessage() {},
    onerror() {},
    close: () => worker.terminate(),
  };
  worker.onmessage = (event: MessageEvent<Reply>) => port.onmessage(event.data);
  worker.onerror = (event) => port.onerror(new Error(event.message));
  worker.onmessageerror = () => port.onerror(new Error('Unreadable lane answer'));
  return port;
}
