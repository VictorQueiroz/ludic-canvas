import type { Result } from './messages.ts';
import type { FromWorker, ToWorker, Unsupported } from './protocol.ts';

export interface LinkOptions {
  /** Where compositor.wasm is. */
  module: string;
  /** Use the worker even if it draws without a graphics card. */
  software?: boolean;
  signal?: AbortSignal;
  /** Called with every picture the worker draws. */
  presented?: (time: number, at: number) => void;
}
/** Each call ends what the one before it allowed. Nothing follows `failed`. */
export interface LinkEvents {
  results(results: readonly Result[]): void;
  prepared(id: number): void;
  dropped(id: number): void;
  tiled(answer: Extract<FromWorker, { type: 'tiled' }>): void;
  tilesDropped(token: number): void;
  /** The context is gone, with every image and the picture. */
  lost(): void;
  /** The context is back, and empty. */
  restored(): void;
  failed(error: Error, reason: Unsupported): void;
}
/** One worker that draws on one canvas. */
export interface Link {
  readonly maxTextureSize: number;
  send(message: Exclude<ToWorker, { type: 'open' | 'start' | 'ping' }>, transfer?: Transferable[]): void;
  close(): void;
}
export class CompositorUnsupported extends Error {
  readonly reason: Unsupported;
  constructor(reason: Unsupported, cause?: unknown) {
    super(`The compositor cannot run in a worker here: ${reason}`, { cause });
    this.reason = reason;
  }
}

/** How long a worker may take to answer. */
const patience = 10_000;
/** How long it may take to load, to build shaders and to get ready. */
const startup = 20_000;
/** After a page was blocked, its timers can run before messages that arrived long ago. */
const grace = 1000;

const errorOf = (reason: unknown) => (reason instanceof Error ? reason : new Error(String(reason)));

function createWorker() {
  if (typeof Worker !== 'function') throw new CompositorUnsupported('no-worker');
  if (typeof OffscreenCanvas !== 'function' || !('transferControlToOffscreen' in HTMLCanvasElement.prototype))
    throw new CompositorUnsupported('no-offscreen-canvas');
  try {
    return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  } catch (error) {
    throw new CompositorUnsupported('worker-blocked', error);
  }
}

/**
 * Starts a worker and asks whether it can draw. Only then is a canvas made for it, since a canvas that was
 * given away cannot be taken back. Rejects with CompositorUnsupported if the page has to draw instead.
 */
export function connectCompositor(
  surface: () => HTMLCanvasElement,
  { module, software = false, signal, presented }: LinkOptions,
  events: LinkEvents,
): Promise<Link> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = createWorker();
    let open = true;
    let connected = false;
    let maxTextureSize = 0;
    /** Runs until the worker is ready, and then while a question is open. */
    let waiting: ReturnType<typeof setTimeout> | undefined;
    let unasked = false;
    const abort = () => {
      close();
      reject(errorOf(signal?.reason));
    };
    const close = () => {
      open = false;
      clearTimeout(waiting);
      signal?.removeEventListener('abort', abort);
      worker.terminate();
    };
    /** Before the canvas is ready, a failure ends the attempt. Later it is an event. */
    const fail = (reason: Unsupported, error: Error) => {
      if (!open) return;
      close();
      if (connected) events.failed(error, reason);
      else reject(new CompositorUnsupported(reason, error));
    };
    const expect = (within: number, otherwise: string) => {
      waiting = setTimeout(() => {
        waiting = setTimeout(() => fail('no-answer', new Error(otherwise)), grace);
      }, within);
    };
    /** Follows what the page sends with a question, one at a time, to learn whether the worker still listens. */
    const ask = () => {
      unasked = false;
      worker.postMessage({ type: 'ping' } satisfies ToWorker);
      expect(patience, 'The compositor stopped answering');
    };
    const answered = () => {
      clearTimeout(waiting);
      waiting = undefined;
      if (unasked) ask();
    };
    const post = (message: ToWorker, transfer: Transferable[] = []) => {
      if (!open) return;
      worker.postMessage(message, transfer);
      if (!connected) return;
      if (waiting === undefined) ask();
      else unasked = true;
    };

    worker.onerror = (event) => {
      event.preventDefault();
      // A policy that forbids the worker and a script that cannot load give no message.
      const { message } = event;
      fail(message ? 'worker-failed' : 'worker-blocked', new Error(message || 'The worker did not start'));
    };
    worker.onmessageerror = () => fail('worker-failed', new Error('The compositor sent an unreadable message'));
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (!open) return;
      switch (data.type) {
        case 'pong':
          answered();
          break;
        case 'support':
          if (data.reason !== undefined) {
            fail(data.reason, new Error(data.reason));
            break;
          }
          ({ maxTextureSize } = data);
          try {
            const canvas = surface().transferControlToOffscreen();
            post({ type: 'start', canvas }, [canvas]);
          } catch (error) {
            fail('no-offscreen-canvas', errorOf(error));
          }
          break;
        case 'ready':
          if (connected) events.restored();
          else {
            connected = true;
            answered();
            resolve({ maxTextureSize, send: post, close });
          }
          break;
        case 'lost':
          if (connected) events.lost();
          break;
        case 'results':
          events.results(data.results);
          break;
        case 'prepared':
          events.prepared(data.id);
          break;
        case 'dropped':
          events.dropped(data.id);
          break;
        case 'tiled':
          events.tiled(data);
          break;
        case 'tiles-dropped':
          events.tilesDropped(data.token);
          break;
        case 'presented':
          presented?.(data.time, data.at);
      }
    };
    signal?.addEventListener('abort', abort, { once: true });
    // An answer to a question would not show that loading goes on, so none is asked before the worker is ready.
    expect(startup, 'The compositor did not start');
    const url = new URL(module, document.baseURI).href;
    const trace = presented !== undefined;
    post({ type: 'open', module: url, origin: performance.timeOrigin, software, trace });
  });
}
