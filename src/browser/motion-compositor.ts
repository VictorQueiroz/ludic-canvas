import type { TimelineDescription } from '../motion/timeline.ts';
import { presentScene, type SceneCommand, type StartScene } from './motion-scene.ts';

/** A rectangle, centered at (x,y) in scene coordinates. Rotation is in radians. */
export interface MotionLayer {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  background: string;
  opacity?: number;
  rotation?: number;
  cornerRadius?: number;
}

/** A retained display list in back-to-front order. Timeline tracks reference layer IDs. */
export interface MotionScene {
  width: number;
  height: number;
  layers: readonly MotionLayer[];
  timeline: TimelineDescription;
  loop?: boolean;
}

export interface MotionCompositorOptions {
  /** Play automatically once ready (default true). */
  autoplay?: boolean;
  /** Freeze playback, including play(), while permitting explicit seeks. Defaults to the browser preference. */
  reducedMotion?: boolean;
  /** Reports errors after ownership has transferred; use a fresh canvas to restart. */
  onError?: (error: Error) => void;
}

export interface MotionCompositor {
  /** True once a dedicated worker has taken ownership of the canvas. */
  readonly threaded: boolean;
  play(): void;
  pause(): void;
  /** Seek in milliseconds. */
  seek(time: number): void;
  /** Fit the scene to a CSS size at the supplied pixel ratio (default 1). CSS layout remains caller-owned. */
  resize(width: number, height: number, dpr?: number): void;
  /** Stop all frames and release the worker. A transferred canvas cannot be reused. */
  destroy(): void;
}

function dimension(value: number) {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError('Motion dimensions must be finite and positive');
  return Math.max(1, Math.round(value));
}

/**
 * Present a scene on a dedicated canvas, independently of React and any UI root.
 * Falls back to local rendering if a drawing worker is unavailable.
 */
export function createMotionCompositor(
  canvas: HTMLCanvasElement,
  scene: MotionScene,
  options: MotionCompositorOptions = {},
): MotionCompositor {
  dimension(scene.width);
  dimension(scene.height);
  const ids = new Set<number>();
  for (const layer of scene.layers) {
    dimension(layer.width);
    dimension(layer.height);
    if (ids.has(layer.id)) throw new RangeError('Motion layer IDs must be unique');
    ids.add(layer.id);
  }
  const snapshot = structuredClone(scene);
  const reduced = options.reducedMotion ?? window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let worker: Worker | undefined;
  let local: ReturnType<typeof presentScene> | undefined;
  let threaded = false;
  let disposed = false;
  // Commands issued during worker negotiation have the same order as on a local canvas.
  const pending: SceneCommand[] = [];
  if (!reduced && (options.autoplay ?? true)) pending.push({ type: 'play' });
  function send(command: SceneCommand) {
    if (disposed) return;
    if (threaded) worker!.postMessage(command);
    else if (local) local(command);
    else pending.push(command);
  }
  function initialize() {
    for (const command of pending) send(command);
    pending.length = 0;
  }
  function destroy() {
    if (disposed) return;
    disposed = true;
    pending.length = 0;
    local?.({ type: 'destroy' });
    local = undefined;
    worker?.terminate();
    worker = undefined;
    threaded = false;
  }
  function fallback() {
    worker?.terminate();
    worker = undefined;
    local = presentScene(canvas, snapshot);
    initialize();
  }
  function fail(error: Error) {
    destroy();
    if (options.onError) options.onError(error);
    else throw error;
  }
  if (
    typeof Worker === 'function' &&
    typeof OffscreenCanvas === 'function' &&
    typeof canvas.transferControlToOffscreen === 'function'
  ) {
    try {
      worker = new Worker(new URL('./motion-worker.js', import.meta.url), { type: 'module' });
    } catch {
      /* A policy may forbid workers. */
    }
  }
  if (worker) {
    worker.onmessage = ({ data }) => {
      if (!worker || disposed) return;
      try {
        if (!data) return fallback();
        const surface = canvas.transferControlToOffscreen();
        threaded = true;
        worker.postMessage({ type: 'start', scene: snapshot, canvas: surface } satisfies StartScene, [surface]);
        initialize();
      } catch (error) {
        fail(error as Error);
      }
    };
    worker.onerror = (event) => {
      if (!worker || disposed) return;
      event.preventDefault();
      if (threaded) fail(new Error(event.message || 'Motion worker failed'));
      else fallback();
    };
  } else fallback();
  return {
    get threaded() {
      return threaded;
    },
    play() {
      if (reduced) return;
      send({ type: 'play' });
    },
    pause() {
      send({ type: 'pause' });
    },
    seek(time) {
      if (!Number.isFinite(time)) throw new RangeError('Expected a finite seek time');
      send({ type: 'seek', time });
    },
    resize(width, height, dpr = 1) {
      dimension(dpr);
      send({ type: 'resize', width: dimension(width * dpr), height: dimension(height * dpr) });
    },
    destroy,
  };
}
