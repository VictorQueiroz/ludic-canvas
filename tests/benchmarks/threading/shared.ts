import { createElement } from 'react';
import {
  CommandRenderer,
  DRAW_COMMAND_STRIDE,
  DrawOp,
  Font,
  FontBook,
  createHeadlessHost,
  createPortableUI,
} from '../../../src/core.ts';
import type { DrawFrame, RenderContext } from '../../../src/core.ts';
import { defaultAssets } from '../../../src/defaults.ts';
import { UiBatch, type Rgba } from '../../../src/gfx/batch.ts';
import { webGLTextures } from '../../../src/gfx/textures.ts';
import type { AtlasJson } from '../../../src/gfx/font.ts';
import { YogaLayout } from '../../../src/wasm/layout.ts';
import { createScene, type Workload } from './scene.tsx';

export const width = 1000;
export const height = 700;
export const scale = 2;
/** Epoch-based, so times from the page and its workers can be compared. */
export const clock = () => performance.timeOrigin + performance.now();
/** The step a frame shows, painted into its corner so that another thread's output can be identified. */
export const mark = (id: number): Rgba => [(id & 255) / 255, ((id >> 8) & 255) / 255, 0.5, 1];
const markSize = 8;

export async function loadFont() {
  const [json, blob] = await Promise.all([
    fetch(defaultAssets.fontMetrics).then((response) => response.json() as Promise<AtlasJson>),
    fetch(defaultAssets.fontAtlas).then((response) => response.blob()),
  ]);
  return { json, blob };
}

export class MarkedBatch extends UiBatch {
  id = 0;
  override end() {
    this.setClip(undefined);
    this.rect(0, 0, markSize, markSize, mark(this.id));
    super.end();
  }
}
class MarkedCommands extends CommandRenderer {
  id = 0;
  override end() {
    this.setClip(undefined);
    this.rect(0, 0, markSize, markSize, mark(this.id));
    super.end();
  }
}

export async function createDrawing(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  font: { json: AtlasJson; blob: Blob },
) {
  canvas.width = width * scale;
  canvas.height = height * scale;
  const attributes = { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true };
  const gl = canvas.getContext('webgl', attributes) as WebGLRenderingContext | null;
  if (!gl) throw new Error('No WebGL');
  const bitmap = await createImageBitmap(font.blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const texture = webGLTextures(gl).upload(bitmap, { premultiply: false, maxSize: 8192 });
  const face = new Font('default', 0, font.json, texture);
  const batch = new MarkedBatch(gl, true);
  batch.setFonts([face]);
  const clear = () => {
    gl.viewport(0, 0, width * scale, height * scale);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  };
  return { gl, face, batch, clear };
}
export type Drawing = Awaited<ReturnType<typeof createDrawing>>;

/** The interface: React, Yoga, text and painting, against any renderer. */
export async function createInterface(workload: Workload, renderer: RenderContext, font: Font) {
  const layout = await YogaLayout.load(defaultAssets.layout);
  const fonts = new FontBook();
  fonts.add(font);
  const scene = createScene(workload);
  const root = createPortableUI({
    host: createHeadlessHost({ width, height, scale }),
    renderer,
    layout,
    fonts,
    onError: (error) => {
      throw error;
    },
  });
  root.render(createElement(scene.App));
  await new Promise((done) => setTimeout(done, 0));
  return { root, scene };
}

/** A renderer whose frames leave the thread as bytes. */
export function createCommands(font: AtlasJson, send: (frame: DrawFrame, id: number) => void) {
  const face = new Font('default', 0, font, {
    handle: {},
    width: font.atlas.width,
    height: font.atlas.height,
    bytes: 0,
  });
  const renderer: MarkedCommands = new MarkedCommands((frame) => send(frame, renderer.id));
  return { face, renderer };
}

/** Draws version 1 commands. This scene's only resource is its font. */
export function replay(commands: Float32Array, { batch, face, clear }: Drawing, id: number) {
  clear();
  batch.id = id;
  batch.begin(width * scale, height * scale, 0);
  const at = (index: number) => commands[index] ?? 0;
  const color = (index: number): Rgba => [at(index), at(index + 1), at(index + 2), at(index + 3)];
  // The marker is the last record; the batch draws its own.
  for (let i = 0; i < commands.length - DRAW_COMMAND_STRIDE; i += DRAW_COMMAND_STRIDE) {
    const x = at(i + 1),
      y = at(i + 2),
      w = at(i + 3),
      h = at(i + 4);
    switch (at(i)) {
      case DrawOp.Clip:
        batch.setClip(x ? [y, w, h, at(i + 5)] : undefined);
        break;
      case DrawOp.Rect:
        batch.rect(x, y, w, h, color(i + 5), at(i + 9));
        break;
      case DrawOp.Ring:
        batch.ring(x, y, w, h, color(i + 5), at(i + 9), at(i + 10));
        break;
      case DrawOp.Glyph:
        batch.glyph(
          face,
          x,
          y,
          x + w,
          y + h,
          [at(i + 9), at(i + 10), at(i + 11), at(i + 12)],
          color(i + 5),
          at(i + 14),
          at(i + 15),
        );
        break;
      default:
        throw new Error(`Unexpected operation ${at(i)}`);
    }
  }
  batch.end();
}

export interface Drawn {
  type: 'drawn';
  id: number;
  at: number;
  ms: number;
}
export type ToWorker =
  | {
      type: 'start';
      mode: 'replay' | 'worker';
      canvas: OffscreenCanvas;
      workload: Workload;
      font: { json: AtlasJson; blob: Blob };
    }
  | { type: 'frame'; id: number; commands: Float32Array }
  | { type: 'shared'; buffer: SharedArrayBuffer }
  | { type: 'input'; id: number }
  /** Advance on the worker's own clock, with nothing coming from the page. */
  | { type: 'animate'; frames: number };
