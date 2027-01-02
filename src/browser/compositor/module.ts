import { present } from '../../present.ts';
import type { compositorImports, ImportsOf } from '../../wasm/imports.ts';
import { start } from '../../wasm/load.ts';
import type { Message, Result } from './messages.ts';
import { webgl } from './webgl.ts';
import { decode, encode } from './wire.ts';

type Exports = {
  lc_open(): number;
  lc_fields(count: number): number;
  lc_commands(count: number): number;
  lc_pixels(count: number): number;
  lc_receive(): number;
  lc_drain(): number;
  lc_results(): number;
  lc_due(): number;
  lc_close(): void;
};
const functions = [
  ...['lc_open', 'lc_fields', 'lc_commands', 'lc_pixels', 'lc_receive'],
  ...['lc_drain', 'lc_results', 'lc_due', 'lc_close'],
];
const matches = (exports: WebAssembly.Exports): exports is WebAssembly.Exports & Exports =>
  functions.every((name) => typeof exports[name] === 'function');

/** native/compositor for one WebGL 2 context. Every call belongs to the thread that owns the context. */
export interface Compositor {
  /** Takes over the textures of images. */
  receive(message: Message): void;
  /** What has happened since the last call. */
  results(): Result[];
  /** Whether presenting again would show something else. */
  due(): boolean;
  /** Frees every resource. */
  close(): void;
  /** WebGL objects that exist, for tests. */
  live(): number;
}

/** `presented` runs after each picture, while the context still holds it. */
export async function openCompositor(
  module: WebAssembly.Module,
  gl: WebGL2RenderingContext,
  presented: () => void = () => {},
): Promise<Compositor> {
  let memory: WebAssembly.Memory | undefined;
  const { calls, live, adopt, abandon, close } = webgl(gl, () => present(memory));
  const surface: ImportsOf<typeof compositorImports>['surface'] = {
    resize(width: number, height: number) {
      if (gl.canvas.width !== width) gl.canvas.width = width;
      if (gl.canvas.height !== height) gl.canvas.height = height;
    },
    present() {
      if (gl.isContextLost()) return 0;
      presented();
      return 1;
    },
  };
  const exports = await start(module, { gl: calls, surface }, matches, (loaded) => ({ memory } = loaded));
  if (!exports.lc_open()) {
    exports.lc_close();
    throw new Error('The compositor could not use this WebGL 2 context');
  }
  return {
    receive(message) {
      let adopted = 0;
      const { fields, commands, pixels } = encode(message, (texture) => (adopted = adopt(texture)));
      // Each pointer is used before the next call, which may grow the memory and detach its buffer.
      const at = exports.lc_fields(fields.length);
      new Float64Array(exports.memory.buffer, at, fields.length).set(fields);
      if (commands) {
        const commandsAt = exports.lc_commands(commands.length);
        new Float32Array(exports.memory.buffer, commandsAt, commands.length).set(commands);
      }
      if (pixels) {
        const pixelsAt = exports.lc_pixels(pixels.length);
        new Uint8Array(exports.memory.buffer, pixelsAt, pixels.length).set(pixels);
      }
      if (exports.lc_receive()) return;
      // The module never saw this texture, so it will not free it.
      abandon(adopted);
      throw new Error(`The compositor could not read a message: ${message.type}`);
    },
    results() {
      const count = exports.lc_drain();
      return count ? decode(new Float64Array(exports.memory.buffer, exports.lc_results(), count)) : [];
    },
    due: () => exports.lc_due() !== 0,
    close() {
      exports.lc_close();
      close();
    },
    live,
  };
}
