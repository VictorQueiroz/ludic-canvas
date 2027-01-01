// Owns the canvas, the retained layers and the clock. Nothing here waits for the page.
import { readQueue } from '../shared-frames.ts';
import { instantiate } from './webgl.ts';
import type { FromCompositor, Pace, Region, Spring, ToCompositor, Watch } from './protocol.ts';

const now = () => performance.timeOrigin + performance.now();
const send = (message: FromCompositor, transfer: Transferable[] = []) => self.postMessage(message, { transfer });
let surface: { gl: WebGL2RenderingContext; width: number; height: number; lead: number; pace: Pace } | undefined;
let compositor: Awaited<ReturnType<typeof instantiate>> | undefined;
let watch: Watch[] = [];
let scheduled = false;
let consumed = 0;
/** Motion whose commit is still on its way. */
let early: Extract<ToCompositor, { type: 'motion' }>[] = [];
const refresh = 1000 / 60;

function schedule() {
  if (scheduled) return;
  scheduled = true;
  if (surface?.pace !== 'timer') {
    requestAnimationFrame(tick);
    return;
  }
  // Deadlines on a fixed grid, so that a late timer does not delay the ones after it.
  const start = performance.now();
  const due = (Math.floor(start / refresh) + 1) * refresh;
  setTimeout(() => tick(due), due - start);
}
function tick(time: number) {
  scheduled = false;
  if (!compositor || !surface) return;
  const { exports } = compositor;
  const start = performance.now();
  const sampled = performance.timeOrigin + time + surface.lead;
  const moving = exports.advance(sampled);
  exports.draw(surface.width, surface.height, 1);
  const ms = performance.now() - start;
  const values = watch.map(({ layer, property }) => exports.presented(layer, property));
  send({
    type: 'report',
    commit: consumed,
    sampled,
    submitted: now(),
    ms,
    values,
    quads: exports.quads(),
    draws: exports.draws(),
    skipped: exports.skipped(),
  });
  if (moving) schedule();
}
function move(springs: Spring[], at: number) {
  for (const { layer, property, from, target, response, damping } of springs)
    if (response === undefined) compositor?.exports.assign(layer, property, target);
    else compositor?.exports.animate(layer, property, from, target, response, damping, at);
}

function start({ springs, regions, at }: { springs: Spring[]; regions: Region[]; at: number }) {
  for (const { layer, limit } of regions) compositor?.exports.scrollable(layer, limit);
  move(springs, at);
}

async function receive(data: ToCompositor) {
  switch (data.type) {
    case 'start': {
      const { canvas, width, height } = data;
      canvas.width = width;
      canvas.height = height;
      const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, premultipliedAlpha: true });
      if (!gl) throw new Error('No WebGL 2');
      const atlas = await createImageBitmap(data.atlas, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      compositor = await instantiate(gl, fetch(data.wasm), data.shaders, atlas);
      surface = { gl, width, height, lead: data.lead, pace: data.pace };
      watch = data.watch;
      send({ type: 'ready' });
      break;
    }
    case 'commit':
      compositor?.commit(data.commands);
      consumed = data.id;
      start(data);
      schedule();
      break;
    case 'follow':
      await readQueue(data.buffer, ({ id, commands }) => {
        compositor?.commit(commands);
        consumed = id;
        for (const motion of early) if (motion.id === id) start(motion);
        early = early.filter((motion) => motion.id > id);
        schedule();
      });
      break;
    case 'motion':
      if (data.id > consumed) early.push(data);
      else {
        start(data);
        schedule();
      }
      break;
    case 'watch':
      ({ watch } = data);
      break;
    case 'fling':
      compositor?.exports.fling(data.layer, data.velocity, data.at);
      schedule();
      break;
    case 'scroll':
      compositor?.exports.scroll_by(data.layer, data.delta, data.at);
      schedule();
      break;
    case 'adopt': {
      if (!compositor || !surface) break;
      const { canvas, x, y, layer } = data;
      compositor.exports.advance(now());
      compositor.exports.draw(surface.width, surface.height, 1);
      const pixels = await createImageBitmap(surface.gl.canvas, x, y, canvas.width, canvas.height);
      canvas.getContext('bitmaprenderer')?.transferFromImageBitmap(pixels);
      compositor.exports.assign(layer, 0, 0);
      schedule();
      // Both canvases show their new contents with this thread's next frame.
      requestAnimationFrame(() => send({ type: 'adopted' }));
      break;
    }
    case 'capture': {
      if (!compositor || !surface) break;
      const { gl, width, height } = surface;
      compositor.exports.advance(data.at);
      compositor.exports.draw(width, height, 1);
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      send({ type: 'pixels', pixels }, [pixels.buffer]);
    }
  }
}
self.onmessage = ({ data }: MessageEvent<ToCompositor>) => {
  // Thrown from a task of its own, a failure reaches the page's `error` event.
  receive(data).catch((error: unknown) =>
    setTimeout(() => {
      throw error;
    }, 0),
  );
};
