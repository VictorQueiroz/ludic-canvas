// Owns the canvas, the retained layers and the clock of one root. Nothing here waits for the page.
import { createTexture } from '../../gfx/gl.ts';
import { present } from '../../present.ts';
import { fetchBytes } from '../../resources.ts';
import { openCompositor, type Compositor } from './module.ts';
import type { ReleaseImage } from './messages.ts';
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
const webkit = /AppleWebKit\//.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent);
const chromium = /Chrome\//.test(navigator.userAgent);

let settings: Settings | undefined;
let module: WebAssembly.Module | undefined;
let surface: { canvas: OffscreenCanvas; gl: WebGL2RenderingContext; compositor: Compositor } | undefined;
/** The canvases of tiles. They outlive a lost context. */
const tiles = new Map<number, { context: ImageBitmapRenderingContext; shows: number }>();
/** Counts the times that tiles were drawn. Copies of their pixels can be ready in another order. */
let round = 0;
type TileMessage = Extract<ToWorker, { type: 'tile' }>;
/** Tiles to draw with the next picture. */
const sketches = new Map<number, TileMessage>();
/** Images those may still name. */
let releases: ReleaseImage[] = [];
/** Answers that wait for the next picture. */
let tokens: number[] = [];
/** Takes the next picture from the surface. */
let take: (() => void) | undefined;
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
  if (scheduled || !visible || !surface) return;
  if (!sketches.size && !tokens.length && !surface.compositor.due()) return;
  scheduled = true;
  if (!webkit) {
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
  drawTiles();
  surface.compositor.receive({ type: 'present', time });
  answer();
  answerTokens();
  if (settings?.trace) send({ type: 'presented', time, at: clock(performance.now()) });
  schedule();
}
/** The top left part of what was just drawn. With software rendering on Linux, Chromium sometimes had no buffer
 * behind the WebGL canvas in an early frame, and bitmaps made from the canvas itself came out black. That was not
 * seen when the whole canvas is taken first; why is not known. It leaves the canvas empty until the next picture,
 * which has to follow in the same frame. Firefox would put all of the whole on the tile's canvas. */
async function cut(canvas: OffscreenCanvas, width: number, height: number) {
  if (!chromium) return createImageBitmap(canvas, 0, 0, width, height);
  const whole = canvas.transferToImageBitmap();
  try {
    return await createImageBitmap(whole, 0, 0, width, height);
  } finally {
    whole.close();
  }
}
/** Waiting tiles may show an image that the page has released, so it stays until they are drawn or dropped. */
function releaseImages() {
  for (const release of releases.splice(0)) surface?.compositor.receive(release);
}
/** Draws every tile that waits, and shows them together. The picture of the root covers them again. */
function drawTiles() {
  if (!surface || !sketches.size) return;
  const { canvas, compositor, gl } = surface;
  const drawn: Promise<{ id: number; bitmap: ImageBitmap }>[] = [];
  const now = ++round;
  let turn = 0;
  for (const { id, picture, turn: asked } of sketches.values()) {
    turn = asked;
    take = () => {
      const { physicalWidth, physicalHeight } = picture;
      drawn.push(cut(canvas, physicalWidth, physicalHeight).then((bitmap) => ({ id, bitmap })));
    };
    try {
      compositor.receive({ type: 'sketch', picture });
    } finally {
      take = undefined;
    }
  }
  sketches.clear();
  answer(turn);
  releaseImages();
  Promise.all(drawn)
    .then((all) => {
      for (const { id, bitmap } of all) {
        const tile = tiles.get(id);
        if (tile && tile.shows < now) {
          tile.context.transferFromImageBitmap(bitmap);
          tile.shows = now;
        } else bitmap.close();
      }
      send({ type: 'tiled', turn, tiles: all.map(({ id }) => id) });
    })
    .catch((error: unknown) => {
      if (!gl.isContextLost()) fail(error);
    });
}
function answerTokens() {
  for (const token of tokens.splice(0)) send({ type: 'tiles-dropped', token });
}
function forget() {
  sketches.clear();
  releases = [];
  // Copies under way are older than anything drawn from now on.
  for (const tile of tiles.values()) tile.shows = round;
  answerTokens();
}
/** `turn` is that of the tiles just drawn. */
function answer(turn = 0) {
  if (!surface) return;
  const results = surface.compositor.results();
  // A lost context says so in an event of its own. After any other failure the compositor never draws again.
  if (results.some(({ type }) => type === 'failed') && !surface.gl.isContextLost())
    fail(new Error('The compositor could not draw'));
  // The page computes motion from the same formulas, so it needs no reports of it.
  const useful = results.filter((result) => {
    if (result.type !== 'refused' || result.sequence) return result.type !== 'moved' && result.type !== 'failed';
    send({ type: 'tiled', turn, tiles: [], refused: result.reason });
    return false;
  });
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

async function open(canvas: OffscreenCanvas, gl: WebGL2RenderingContext) {
  if (!module) throw new Error('The compositor is not loaded');
  const compositor = await openCompositor(module, gl, () => take?.());
  // The context can go while the module starts. The next `webglcontextrestored` tries again.
  if (gl.isContextLost()) return;
  surface = { canvas, gl, compositor };
  send({ type: 'ready' });
}
function start(canvas: OffscreenCanvas) {
  const gl = canvas.getContext('webgl2', attributes);
  if (!gl) throw new Error('The worker could not draw on its canvas');
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    surface?.compositor.close();
    surface = undefined;
    forget();
    send({ type: 'lost' });
  });
  canvas.addEventListener('webglcontextrestored', () => {
    open(canvas, gl).catch(fail);
  });
  return open(canvas, gl);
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
    case 'tile': {
      const { id, canvas } = data;
      const context = canvas?.getContext('bitmaprenderer');
      if (context) tiles.set(id, { context, shows: 0 });
      if (!surface) return;
      sketches.set(id, data);
      break;
    }
    case 'drop-tiles':
      for (const id of data.tiles) {
        tiles.delete(id);
        sketches.delete(id);
      }
      if (!sketches.size && releases.length) {
        releaseImages();
        answer();
      }
      if (data.token) tokens.push(data.token);
      if (!surface) answerTokens();
      break;
    case 'release':
      if (sketches.size) {
        releases.push(data);
        return;
      }
      surface?.compositor.receive(data);
      answer();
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
