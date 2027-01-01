import { createMotionCompositor, type MotionScene } from '../../../src/browser/motion-compositor.ts';
import { cell, now, observe } from './probe.ts';
import { decode, type Submission } from './frames.ts';

const duration = 1200;
const scene: MotionScene = {
  width: 300,
  height: 150,
  layers: [{ id: 1, x: 20, y: 50, width: 16, height: 64, background: 'black' }],
  timeline: {
    type: 'step',
    tracks: [
      { layer: 1, property: 'translateX', from: 0, to: 260, spec: { type: 'timing', curve: 'linear', duration } },
    ],
  },
};
export type Mode = 'single' | 'owned' | 'application' | 'csp' | 'missing' | 'post' | 'loss' | 'control';
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Independent rAF changes, without canvas transfer or playback. Missing updates
// include browser coalescing, so this estimates capture loss from above.
async function control(submissions: Submission[]) {
  const bar = document.createElement('div'),
    marker = document.createElement('div');
  bar.style.cssText = 'top:18px;width:16px;height:64px';
  marker.style.cssText = 'width:4px;height:3px';
  document.body.append(bar, marker);
  const start = now();
  do {
    await new Promise(requestAnimationFrame);
    const id = submissions.length,
      x = Math.round(20 + 260 * Math.min(1, (now() - start) / duration));
    const { left, top } = cell(id);
    bar.style.left = x - 8 + 'px';
    marker.style.left = left + 'px';
    marker.style.top = top + 'px';
    submissions.push({ id, x, at: now() });
  } while (now() - start < duration);
}

// Headless Chrome records a picture when the page changes, and can miss a worker's canvas on a still page.
// Every mode therefore changes one pixel, outside the motion and the markers, on each page frame.
function heartbeat() {
  const pixel = document.createElement('div');
  pixel.style.cssText = 'left:299px;top:149px;width:1px;height:1px';
  document.body.append(pixel);
  let frames = 0;
  const beat = () => {
    pixel.style.opacity = frames++ % 2 ? '0.4' : '0.6';
    requestAnimationFrame(beat);
  };
  beat();
}

async function run(mode: Mode) {
  heartbeat();
  const submissions: Submission[] = [];
  const events: { at: number; event: string }[] = [];
  const note = (event: string) => events.push({ at: now(), event });
  const transfer: { posted?: number; received?: number; postMs?: number; workerOffset?: number } = {};
  let reason: string | null = null;
  const app = document.createElement('canvas');
  const supplied = ['single', 'application', 'post', 'loss'].includes(mode);
  if (supplied) document.body.append(app);
  observe(CanvasRenderingContext2D.prototype, false, (s) => submissions.push(s));
  if (mode === 'missing') {
    Object.defineProperty(window, 'Worker', { value: undefined });
    reason = 'injected: Worker missing';
  } else if (typeof Worker === 'function') {
    window.Worker = class extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener('error', () => {
          reason ??= 'observed: worker error';
        });
        this.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
          if (data === true) note('worker ready');
          if (data === false) reason = 'observed: worker declined';
          if (typeof data !== 'object' || data === null) return;
          if (
            'received' in data &&
            typeof data.received === 'number' &&
            'offset' in data &&
            typeof data.offset === 'number'
          ) {
            transfer.received = data.received;
            transfer.workerOffset = data.offset;
          }
          if (
            'id' in data &&
            typeof data.id === 'number' &&
            'x' in data &&
            typeof data.x === 'number' &&
            'at' in data &&
            typeof data.at === 'number'
          ) {
            submissions.push({ id: data.id, x: data.x, at: data.at });
            if (mode === 'loss' && !reason && data.x >= 100 && data.x < 280) {
              reason = 'injected: worker error during playback';
              note(reason);
              this.postMessage('fail');
            }
          }
        });
        const post = this.postMessage.bind(this);
        this.postMessage = (message: unknown, options?: Transferable[] | StructuredSerializeOptions) => {
          if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'start') {
            const before = now();
            if (mode === 'post') {
              reason = 'injected: start postMessage threw';
              note(reason);
              throw new Error(reason);
            }
            if (!Array.isArray(options)) throw new Error('Expected transfer list');
            post(message, options);
            transfer.posted = now();
            transfer.postMs = transfer.posted - before;
            note('start posted');
          } else if (Array.isArray(options)) post(message, options);
          else post(message, options);
        };
      }
    };
  }
  document.addEventListener('securitypolicyviolation', (e) => note(e.violatedDirective));
  if (mode === 'csp') reason = 'injected: worker-src none';
  const clockOffsets = [Date.now() - now()];
  const start = now();
  const player =
    mode === 'control'
      ? null
      : createMotionCompositor(supplied ? app : { container: document.body }, scene, {
          reducedMotion: false,
          recoverCanvas:
            supplied && mode !== 'single'
              ? (old, error) => {
                  note(error.message);
                  const fresh = document.createElement('canvas');
                  old.replaceWith(fresh);
                  return fresh;
                }
              : undefined,
          onError: (error) => note(error.message),
        });
  if (player) await wait(duration + (mode === 'loss' ? 1050 : 500));
  else {
    await control(submissions);
    await wait(250);
  }
  clockOffsets.push(Date.now() - now());
  const threaded = player?.threaded;
  player?.destroy();
  submissions.sort((a, b) => a.at - b.at);
  const effective =
    mode === 'control'
      ? 'control'
      : !submissions.length
        ? 'none'
        : threaded
          ? 'worker'
          : submissions.some((s) => s.id >= 512)
            ? 'worker then single'
            : 'single';
  const requested = mode === 'single' || mode === 'control' ? mode : 'worker';
  return {
    start,
    requested,
    effective,
    reason: requested === 'worker' && effective !== 'worker' ? (reason ?? 'unknown') : null,
    events,
    clockOffsets,
    transfer,
    handoffMs: transfer.received === undefined ? null : transfer.received - start,
    isolated: crossOriginIsolated,
    submissions,
  };
}

async function read(images: string[]) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('No decoder');
  const poses = [];
  for (const data of images) {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    if (image.width !== 300 || image.height !== 150) throw new Error('Unexpected recording size');
    ctx.drawImage(image, 0, 0);
    poses.push(decode(ctx.getImageData(0, 0, 300, 150).data));
  }
  return poses;
}
declare global {
  interface Window {
    presentation: { run: typeof run; read: typeof read };
  }
}
window.presentation = { run, read };
