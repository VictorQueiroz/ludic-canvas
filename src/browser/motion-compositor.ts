import { SurfaceSync } from './surface-sync.ts';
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
  /** Allow worker transfer. After failure, supply a fresh canvas for local playback.
   * The application owns any DOM replacement. Without this, a supplied canvas stays local. */
  recoverCanvas?: (previous: HTMLCanvasElement, error: Error) => HTMLCanvasElement;
  /** Reports failure when local recovery cannot start. */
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
 * Pass a container to let the library create, recover and remove its own canvas.
 * Application canvases stay local unless a recovery callback is provided.
 */
export function createMotionCompositor(
  target: HTMLCanvasElement | { container: HTMLElement },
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
  const container = 'container' in target ? target.container : undefined;
  let canvas = 'container' in target ? target.container.ownerDocument.createElement('canvas') : target;
  container?.append(canvas);
  let worker: Worker | undefined;
  let local: ReturnType<typeof presentScene> | undefined;
  let threaded = false,
    disposed = false;
  let playing = !reduced && (options.autoplay ?? true);
  let size: Extract<SceneCommand, { type: 'resize' }> | undefined;
  let seek: Extract<SceneCommand, { type: 'seek' }> | undefined;

  const surface = new SurfaceSync();
  const owner = canvas.ownerDocument;
  let hidden = !!owner?.hidden;
  function visibility() {
    if (hidden === owner.hidden || disposed) return;
    hidden = owner.hidden;
    dispatch({ type: hidden ? 'suspend' : 'resume' });
  }
  owner?.addEventListener('visibilitychange', visibility);
  const pending: SceneCommand[] = hidden ? [{ type: 'suspend' }] : [];
  if (playing) pending.push({ type: 'play' });
  // Keep negotiation order, but never retain a running command log. After a crash
  // restart at the explicit seek, never infer the worker's displayed frame.
  function send(command: SceneCommand) {
    if (disposed) return;
    if (command.type === 'resize') size = command;
    if (command.type === 'seek') seek = command;
    if (command.type === 'play' || command.type === 'pause') playing = command.type === 'play';
    dispatch(command);
  }
  function dispatch(command: SceneCommand) {
    if (local) drawLocal(command);
    else if (threaded) {
      try {
        worker!.postMessage(command);
      } catch (error) {
        recover(error as Error);
      }
    } else if (worker) pending.push(command);
  }
  function drawLocal(command: SceneCommand) {
    if (command.type === 'resize' && !surface.apply(command)) return;
    local!(command);
    if (command.type === 'resize') surface.commit(command);
  }
  function initialize(dispatch: (command: SceneCommand) => void) {
    for (const command of pending) dispatch(command);
    pending.length = 0;
  }
  function replay(dispatch: (command: SceneCommand) => void) {
    if (size) dispatch(size);
    if (seek) dispatch(seek);
    if (hidden) dispatch({ type: 'suspend' });
    if (playing) dispatch({ type: 'play' });
  }
  function stopWorker() {
    threaded = false;
    worker?.terminate();
    worker = undefined;
  }
  function destroy() {
    if (disposed) return;
    disposed = true;
    owner?.removeEventListener('visibilitychange', visibility);
    canvas.removeEventListener?.('contextrestored', restore);
    surface.reset();
    pending.length = 0;
    stopWorker();
    local?.({ type: 'destroy' });
    local = undefined;
    if (container) canvas.remove();
  }
  function restore() {
    if (!local || disposed) return;
    drawLocal({ type: 'restore' });
  }
  function recover(reason?: Error) {
    const detached = threaded;
    const focused = detached && owner?.activeElement === canvas;
    surface.reset();
    stopWorker();
    try {
      if (detached) {
        if (container) {
          const fresh = canvas.cloneNode(false) as HTMLCanvasElement;
          canvas.replaceWith(fresh);
          canvas = fresh;
        } else {
          const replacement = options.recoverCanvas!(canvas, reason!);
          if (disposed) return;
          if (!replacement || replacement === canvas) throw new Error('Expected a fresh motion canvas');
          canvas = replacement;
        }
      }
      local = presentScene(canvas, snapshot);
      canvas.addEventListener?.('contextrestored', restore);
      if (detached) {
        pending.length = 0;
        replay(drawLocal);
        if (focused && owner.activeElement === owner.body) canvas.focus({ preventScroll: true });
      } else initialize(drawLocal);
    } catch (error) {
      destroy();
      if (options.onError) options.onError(error as Error);
      else throw error;
    }
  }
  if (
    (container || options.recoverCanvas) &&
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
      if (threaded) {
        if (data?.type === 'resize' && surface.apply(data)) surface.commit(data);
        else if (data?.type === 'lost') recover(new Error('Worker canvas lost'));
        return;
      }
      if (data !== true) return recover();
      try {
        const surface = canvas.transferControlToOffscreen();
        threaded = true;
        worker.postMessage({ type: 'start', scene: snapshot, canvas: surface } satisfies StartScene, [surface]);
        initialize((command) => worker!.postMessage(command));
      } catch (error) {
        recover(error as Error);
      }
    };
    worker.onerror = (event) => {
      if (!worker || disposed) return;
      event.preventDefault();
      recover(new Error(event.message || 'Motion worker failed'));
    };
    worker.onmessageerror = () => {
      if (worker && !disposed) recover(new Error('Unreadable motion message'));
    };
  } else recover();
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
      send({ type: 'resize', ...surface.request(dimension(width * dpr), dimension(height * dpr), dpr) });
    },
    destroy,
  };
}
