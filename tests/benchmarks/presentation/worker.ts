import { observe } from './probe.ts';
import '../../../src/browser/motion-worker.ts';

observe(OffscreenCanvasRenderingContext2D.prototype, true, (sample) => self.postMessage(sample));
self.addEventListener(
  'message',
  ({ data }: MessageEvent<unknown>) => {
    if (data === 'fail') throw new Error('Injected worker loss');
    if (typeof data === 'object' && data !== null && 'type' in data && data.type === 'start') {
      const received = performance.timeOrigin + performance.now();
      self.postMessage({ received, offset: Date.now() - received });
    }
  },
  { capture: true },
);
