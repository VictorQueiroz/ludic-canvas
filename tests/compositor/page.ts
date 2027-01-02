// Draws the scenes in a browser: with the renderer the package ships, and with the compositor as WebAssembly.
import { openCompositor } from '../../src/browser/compositor/module.ts';
import { UiBatch } from '../../src/gfx/batch.ts';
import { createTexture, type Texture } from '../../src/gfx/gl.ts';
import { createAssets, record } from './recording.ts';
import { pen, scenes, size } from './scenes.ts';

function context() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: true });
  if (!gl) throw new Error('This browser has no WebGL 2');
  return gl;
}

/** Rows from the top, as base64. */
function capture(gl: WebGL2RenderingContext) {
  const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  const error = gl.getError();
  if (error) throw new Error(`WebGL error ${error}`);
  let text = '';
  for (let y = height - 1; y >= 0; y--)
    text += String.fromCharCode(...pixels.subarray(y * width * 4, (y + 1) * width * 4));
  return btoa(text);
}

/** Null for a scene this renderer cannot draw. */
function today() {
  const gl = context();
  const textures = new Map<unknown, Texture>();
  const assets = createAssets((pixels) => {
    const texture = createTexture(gl, pixels, { premultiply: false });
    textures.set(texture.handle, texture);
    return texture;
  });
  const batch = new UiBatch(gl, true);
  batch.setFonts([assets.font]);
  return scenes.map(({ time = 0, place, paint, motion }) => {
    if (motion) return null;
    gl.viewport(0, 0, size, size);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    batch.begin(size, size, time / 1000);
    paint(batch, assets, pen(place ?? { x: 0, y: 0, scale: 1, opacity: 1 }));
    batch.end();
    return capture(gl);
  });
}

async function compositor(module: string) {
  const gl = context();
  const pictures: string[] = [];
  const bytes = Uint8Array.from(atob(module), (character) => character.charCodeAt(0));
  const player = await openCompositor(await WebAssembly.compile(bytes), gl, () => pictures.push(capture(gl)));
  for (const message of record()) {
    if (message.type === 'image' && message.source instanceof Uint8Array) {
      // As the package does, which uploads a decoded image without a copy in WebAssembly.
      const { id, width, height, source } = message;
      const { handle } = createTexture(gl, { width, height, data: source }, { premultiply: false });
      player.receive({ type: 'image', id, width, height, source: handle });
    } else player.receive(message);
    const problem = player.results().find(({ type }) => type === 'refused' || type === 'failed');
    if (problem) throw new Error(`The compositor reported ${JSON.stringify(problem)}`);
  }
  player.close();
  if (player.live()) throw new Error(`The compositor left ${player.live()} WebGL objects`);
  return pictures;
}

function renderer() {
  const gl = context();
  return String(gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER));
}

const api = { today, compositor, renderer };
export type Comparison = typeof api;
declare global {
  interface Window {
    comparison: Comparison;
  }
}
window.comparison = api;
