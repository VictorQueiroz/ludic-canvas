import { clock, createCommands, createDrawing, createInterface, height, loadFont, scale, width } from './shared.ts';
import type { Drawn, ToWorker } from './shared.ts';
import { runRoots } from './roots.ts';
import type { Workload } from './scene.tsx';

export type Mode = 'page' | 'replay' | 'shared' | 'worker';
export interface Options {
  mode: Mode;
  workload: Workload;
  frames: number;
  /** Block the page for this long, this often, as other application code would. */
  block?: { ms: number; every: number };
  /** Keep this many other cores busy. */
  burn?: number;
  /** Read back which step the canvas shows in each animation frame. Costs a readback. */
  sync?: boolean;
  /** The application animates by itself. In `worker` it then needs nothing from the page. */
  animate?: boolean;
  /** Ask the browser for the page's and its workers' memory. It answers after a collection, many seconds later. */
  memory?: boolean;
}

const spin = (ms: number) => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};
const quantile = (values: number[], q: number) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))];
const spread = (values: number[]) => ({
  p50: quantile(values, 0.5),
  p95: quantile(values, 0.95),
  max: quantile(values, 1),
  n: values.length,
});

export async function run(options: Options) {
  const { mode, workload, frames } = options;
  const canvas = document.createElement('canvas');
  canvas.style.cssText = `width:${width}px;height:${height}px;display:block`;
  document.body.replaceChildren(canvas);
  const burners = Array.from(
    { length: options.burn ?? 0 },
    () => new Worker(URL.createObjectURL(new Blob(['for(;;);']))),
  );

  const startedAt = performance.now();
  const font = await loadFont();
  const inputs = new Map<number, number>();
  const delays: number[] = [];
  const drawnAt: number[] = [];
  const drawMs: number[] = [];
  const pageMs: number[] = [];
  let last = 0;
  const waiting = new Map<number, () => void>();
  const drawn = (message: Drawn) => {
    last = message.id;
    drawnAt.push(message.at);
    if (mode !== 'page') drawMs.push(message.ms);
    // A frame shows every input up to its own, so older skipped inputs count until now.
    for (const [id, at] of inputs)
      if (id <= message.id) {
        delays.push(message.at - at);
        inputs.delete(id);
      }
    for (const [id, done] of waiting) if (id <= message.id) done();
  };

  let frame: (id: number) => void;
  let worker: Worker | undefined;
  let animate: (() => void) | undefined;
  if (mode === 'page') {
    const drawing = await createDrawing(canvas, font);
    const ui = await createInterface(workload, drawing.batch, drawing.face);
    drawing.clear();
    ui.root.frame(performance.now());
    frame = (id) => {
      ui.scene.advance();
      drawing.clear();
      drawing.batch.id = id;
      const start = performance.now();
      ui.root.frame(performance.now());
      drawn({ type: 'drawn', id, at: clock(), ms: performance.now() - start });
    };
  } else {
    const remote = (worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
    const post = (message: ToWorker, transfer: Transferable[] = []) => remote.postMessage(message, transfer);
    const ready = new Promise<void>((done, fail) => {
      remote.onerror = (event) => fail(new Error(event.message));
      remote.onmessage = ({ data }: MessageEvent<Drawn | { type: 'ready' }>) =>
        data.type === 'ready' ? done() : drawn(data);
    });
    const surface = canvas.transferControlToOffscreen();
    post({ type: 'start', mode: mode === 'worker' ? 'worker' : 'replay', canvas: surface, workload, font }, [surface]);
    if (mode === 'worker') {
      await ready;
      frame = (id) => post({ type: 'input', id });
      if (options.animate) animate = () => post({ type: 'animate', frames });
    } else {
      const shared = mode === 'shared' ? new SharedArrayBuffer(16 + 4 * 24 * 20000) : undefined;
      const header = shared && new Int32Array(shared, 0, 4);
      const body = shared && new Float32Array(shared, 16);
      const { face, renderer } = createCommands(font.json, ({ commands }, id) => {
        if (header && body) {
          body.set(commands);
          Atomics.store(header, 1, id);
          Atomics.store(header, 2, commands.length);
          Atomics.add(header, 0, 1);
          Atomics.notify(header, 0);
        } else {
          // Borrowed until the next frame, so the worker gets a copy.
          const copy = commands.slice();
          post({ type: 'frame', id, commands: copy }, [copy.buffer]);
        }
      });
      const [ui] = await Promise.all([createInterface(workload, renderer, face), ready]);
      if (shared) post({ type: 'shared', buffer: shared });
      const first = new Promise<void>((done) => waiting.set(0, done));
      ui.root.frame(performance.now());
      await first;
      waiting.clear();
      frame = (id) => {
        ui.scene.advance();
        renderer.id = id;
        ui.root.frame(performance.now());
      };
    }
  }
  const startup = performance.now() - startedAt;
  drawnAt.length = drawMs.length = 0;

  const probe = document.createElement('canvas');
  probe.width = probe.height = 1;
  const pixel = options.sync ? probe.getContext('2d', { willReadFrequently: true }) : null;
  const lag: number[] = [];
  // Beside the canvas, the same step as ordinary page content. A screen recording shows both.
  const twin = document.createElement('div');
  twin.style.cssText = `position:absolute;left:${width + 20}px;top:0;width:40px;height:40px`;
  if (options.sync) document.body.append(twin);

  let blocking = true;
  if (options.block) {
    const { ms, every } = options.block;
    const next = () => {
      if (!blocking) return;
      spin(ms);
      setTimeout(next, every - ms);
    };
    setTimeout(next, every);
  }
  // Inputs arrive on their own schedule, not in step with the display.
  let id = 0;
  const intervals: number[] = [];
  const begin = performance.now();
  animate?.();
  if (animate) await new Promise<void>((done) => waiting.set(frames, done));
  else
    await new Promise<void>((done) => {
      let previous = 0;
      const tick = (now: number) => {
        if (previous) intervals.push(now - previous);
        previous = now;
        if (id > 0 && pixel) {
          // Before this frame draws: what is on the canvas now, against the newest step the page has.
          pixel.drawImage(canvas, 2, 2, 1, 1, 0, 0, 1, 1);
          const [r = 0, g = 0] = pixel.getImageData(0, 0, 1, 1).data;
          if (mode !== 'page') lag.push(id - (r + g * 256));
        }
        const start = performance.now();
        inputs.set(++id, clock());
        if (options.sync) twin.style.background = `rgb(${id & 255},${(id >> 8) & 255},128)`;
        frame(id);
        pageMs.push(performance.now() - start);
        if (id < frames) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
  const elapsed = performance.now() - begin;
  if (last < id) await new Promise<void>((done) => waiting.set(id, done));
  blocking = false;
  for (const burner of burners) burner.terminate();
  const gaps = drawnAt.slice(1).map((at, index) => at - (drawnAt[index] ?? at));
  let memory: number | undefined;
  if (options.memory && 'measureUserAgentSpecificMemory' in performance) {
    const measure = Reflect.get(performance, 'measureUserAgentSpecificMemory') as () => Promise<{ bytes: number }>;
    memory = (await measure.call(performance)).bytes;
  }
  // The last frame reaches the screen only if its worker is still alive then.
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  worker?.terminate();
  return {
    ...options,
    isolated: crossOriginIsolated,
    startup,
    memory,
    elapsed,
    framesDrawn: drawnAt.length,
    pageMs: pageMs.length ? spread(pageMs) : undefined,
    drawMs: drawMs.length ? spread(drawMs) : undefined,
    inputToSubmit: delays.length ? spread(delays) : undefined,
    drawGap: spread(gaps),
    pageInterval: intervals.length ? spread(intervals) : undefined,
    lag: lag.length ? spread(lag) : undefined,
    size: [width * scale, height * scale],
  };
}
Object.assign(window, { run, runRoots });
