// Draws the scenes in a browser: with the renderer the package ships, and with the compositor as WebAssembly.
import { UiBatch } from '../../src/gfx/batch.ts';
import { createTexture, type Texture } from '../../src/gfx/gl.ts';
import { createAssets, record } from './recording.ts';
import { pen, scenes, size } from './scenes.ts';
import { webgl } from './webgl.ts';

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
  const batch = new UiBatch(gl);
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

type Exports = {
  memory: WebAssembly.Memory;
  _initialize(): void;
  lc_open(): number;
  lc_words(count: number): number;
  lc_play(): number;
  lc_close(): void;
};
function check(exports: WebAssembly.Exports): asserts exports is WebAssembly.Exports & Exports {
  if (!(exports.memory instanceof WebAssembly.Memory)) throw new Error('The module exports no memory');
  for (const name of ['_initialize', 'lc_open', 'lc_words', 'lc_play', 'lc_close'])
    if (typeof exports[name] !== 'function') throw new Error(`The module exports no ${name}`);
}

async function compositor(module: string) {
  const gl = context();
  const pictures: string[] = [];
  const memory: { current?: WebAssembly.Memory } = {};
  const { calls, live } = webgl(gl, () => {
    if (!memory.current) throw new Error('The module is not ready');
    return memory.current;
  });
  const surface = {
    resize(width: number, height: number) {
      if (gl.canvas.width !== width) gl.canvas.width = width;
      if (gl.canvas.height !== height) gl.canvas.height = height;
    },
    present: () => pictures.push(capture(gl)),
  };
  const bytes = Uint8Array.from(atob(module), (character) => character.charCodeAt(0));
  const { instance } = await WebAssembly.instantiate(bytes, { gl: calls, surface });
  const { exports } = instance;
  check(exports);
  memory.current = exports.memory;
  exports._initialize();
  if (!exports.lc_open()) throw new Error('The compositor could not use the context');
  const recording = record();
  const at = exports.lc_words(recording.length);
  new Float32Array(exports.memory.buffer, at, recording.length).set(recording);
  if (!exports.lc_play()) throw new Error('The compositor refused the recording');
  exports.lc_close();
  if (live()) throw new Error(`The compositor left ${live()} WebGL objects`);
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
