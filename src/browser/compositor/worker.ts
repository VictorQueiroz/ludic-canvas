// Owns the canvas, the retained layers and the clock of one root. Nothing here waits for the page.
import { createTexture } from '../../gfx/gl.ts';
import { present } from '../../present.ts';
import { fetchBytes } from '../../resources.ts';
import { openCompositor, type Compositor } from './module.ts';
import type { FromWorker, ToWorker } from './protocol.ts';

type Settings = Extract<ToWorker, { type: 'open' }>;

const send = (message: FromWorker) => self.postMessage(message);
const attributes: WebGLContextAttributes = {
  alpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: true,
};
const refresh = 1000 / 60;
// WebKit gives a worker about 51 animation frames a second. Its page draws at most 60, so a timer is
// enough there. Browsers on iOS are WebKit too, whatever their name.
const timed = /AppleWebKit\//.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent);

let settings: Settings | undefined;
let module: WebAssembly.Module | undefined;
let surface: { gl: WebGL2RenderingContext; compositor: Compositor } | undefined;
let scheduled = false;
let visible = true;
let last = 0;

/** The page's clock. */
const clock = (time: number) => time + performance.timeOrigin - (settings?.origin ?? 0);

/** WebGL takes a bitmap's pixels as they are, whatever its settings. WebKit keeps those of a copied canvas
 * without their alpha applied, but applies it when they come from a canvas. */
function redraw(bitmap: ImageBitmap) {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  present(canvas.getContext('2d'), '2D context').drawImage(bitmap, 0, 0);
  return canvas;
}

/** Thrown from a task of its own, a failure reaches the page's `error` event. */
function fail(error: unknown) {
  setTimeout(() => {
    throw error;
  }, 0);
}

function schedule() {
  if (scheduled || !visible || !surface?.compositor.due()) return;
  scheduled = true;
  if (!timed) {
    requestAnimationFrame(draw);
    return;
  }
  // Deadlines on a fixed grid, so that a late timer does not delay the ones after it. A timer can also
  // be early, and must not draw the same moment again.
  const start = performance.now();
  const due = (Math.max(Math.floor(start / refresh), last) + 1) * refresh;
  last = Math.round(due / refresh);
  setTimeout(draw, due - start, due);
}
function draw(now: number) {
  scheduled = false;
  if (!surface || !visible) return;
  const time = clock(now);
  surface.compositor.receive({ type: 'present', time });
  answer();
  if (settings?.trace) send({ type: 'presented', time, at: clock(performance.now()) });
  schedule();
}
function answer() {
  if (!surface) return;
  const results = surface.compositor.results();
  // A lost context says so in an event of its own. After any other failure the compositor never draws again.
  if (results.some(({ type }) => type === 'failed') && !surface.gl.isContextLost())
    fail(new Error('The compositor could not draw'));
  // The page computes motion from the same formulas, so it needs no reports of it.
  const useful = results.filter(({ type }) => type !== 'moved' && type !== 'failed');
  if (useful.length) send({ type: 'results', results: useful });
}

/** A context without a graphics card behind it, by the browser's own judgment or by the name of the driver. */
function software(gl: WebGL2RenderingContext | null) {
  if (!gl) return true;
  const names = gl.getExtension('WEBGL_debug_renderer_info');
  const name: unknown = gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(String(name));
}
/** Tries everything on a canvas of its own, because the page's canvas can never be taken back. */
async function support(options: Settings): Promise<FromWorker> {
  if (typeof requestAnimationFrame !== 'function') return { type: 'support', reason: 'no-animation-frames' };
  const canvas = new OffscreenCanvas(1, 1);
  const careful = canvas.getContext('webgl2', { ...attributes, failIfMajorPerformanceCaveat: true });
  const gl = careful ?? canvas.getContext('webgl2', attributes);
  if (!gl) return { type: 'support', reason: 'no-webgl2' };
  try {
    if (!options.software && software(careful)) return { type: 'support', reason: 'no-graphics-card' };
    module = await WebAssembly.compile(await fetchBytes(options.module, { label: 'Compositor' }));
    (await openCompositor(module, gl)).close();
    return { type: 'support', maxTextureSize: Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) };
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

async function open(gl: WebGL2RenderingContext) {
  if (!module) throw new Error('The compositor is not loaded');
  const compositor = await openCompositor(module, gl);
  // The context can go while the module starts. The next `webglcontextrestored` tries again.
  if (gl.isContextLost()) return;
  surface = { gl, compositor };
  send({ type: 'ready' });
}
function start(canvas: OffscreenCanvas) {
  const gl = canvas.getContext('webgl2', attributes);
  if (!gl) throw new Error('The worker could not draw on its canvas');
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    surface?.compositor.close();
    surface = undefined;
    send({ type: 'lost' });
  });
  canvas.addEventListener('webglcontextrestored', () => {
    open(gl).catch(fail);
  });
  return open(gl);
}

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  switch (data.type) {
    case 'open':
      settings = data;
      support(data).then(send).catch(fail);
      return;
    case 'start':
      start(data.canvas).catch(fail);
      return;
    case 'ping':
      send({ type: 'pong' });
      return;
    case 'visible':
      ({ visible } = data);
      break;
    case 'bitmap': {
      const { id, bitmap, premultiply } = data;
      if (surface) {
        const { gl, compositor } = surface;
        const source = premultiply ? redraw(bitmap) : bitmap;
        const { handle, width, height } = createTexture(gl, source, { premultiply, maxSize: Infinity });
        compositor.receive({ type: 'image', id, width, height, source: handle });
      }
      bitmap.close();
      return;
    }
    default:
      // What was under way when the context was lost means nothing to the next one.
      surface?.compositor.receive(data);
      answer();
  }
  schedule();
};
