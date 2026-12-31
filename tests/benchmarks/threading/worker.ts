import { clock, createDrawing, createInterface, replay } from './shared.ts';
import type { Drawing, Drawn, ToWorker } from './shared.ts';

let drawing: Drawing | undefined;
let ui: Awaited<ReturnType<typeof createInterface>> | undefined;
let pending: { id: number; commands: Float32Array } | undefined;
let input: number | undefined;
let shown = 0;
const report = (message: Drawn) => self.postMessage(message);

function drawPending() {
  const frame = pending;
  pending = undefined;
  if (!frame || !drawing) return;
  const start = performance.now();
  replay(frame.commands, drawing, frame.id);
  const ms = performance.now() - start;
  report({ type: 'drawn', id: frame.id, at: clock(), ms });
}

/** The application's own loop: at most one frame per display refresh, with the newest input. */
function drawInterface() {
  const id = input;
  input = undefined;
  if (id === undefined || !drawing || !ui) return;
  const start = performance.now();
  for (; shown < id; shown++) ui.scene.advance();
  drawing.clear();
  drawing.batch.id = id;
  ui.root.frame(performance.now());
  const ms = performance.now() - start;
  report({ type: 'drawn', id, at: clock(), ms });
}

// In every current browser, but not yet in this project's TypeScript library setting.
type WaitAsync = (
  array: Int32Array,
  index: number,
  value: number,
) => { async: boolean; value: Promise<string> | string };
const waitAsync = Reflect.get(Atomics, 'waitAsync') as WaitAsync;

/** Header: sequence, id, length. The writer overwrites a frame that nobody has drawn yet. */
async function follow(buffer: SharedArrayBuffer) {
  const header = new Int32Array(buffer, 0, 4);
  const body = new Float32Array(buffer, 16);
  for (let seen = 0; ;) {
    await waitAsync(header, 0, seen).value;
    seen = Atomics.load(header, 0);
    pending = { id: Atomics.load(header, 1), commands: body.slice(0, Atomics.load(header, 2)) };
    drawPending();
  }
}

self.onmessage = async ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'start') {
    drawing = await createDrawing(data.canvas, data.font);
    if (data.mode === 'worker') {
      ui = await createInterface(data.workload, drawing.batch, drawing.face);
      drawing.clear();
      ui.root.frame(performance.now());
    }
    self.postMessage({ type: 'ready' });
  } else if (data.type === 'frame') {
    // Messages already queued behind this one hold newer frames. Draw only the last.
    const idle = !pending;
    pending = data;
    if (idle) setTimeout(drawPending, 0);
  } else if (data.type === 'shared') await follow(data.buffer);
  else if (data.type === 'animate') {
    const tick = () => {
      input = shown + 1;
      drawInterface();
      if (shown < data.frames) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  } else {
    const idle = input === undefined;
    input = data.id;
    if (idle) requestAnimationFrame(drawInterface);
  }
};
