import { createElement } from 'react';
import { createHeadlessHost, createPortableUI, FontBook } from '../../../src/core.ts';
import { defaultAssets } from '../../../src/defaults.ts';
import { YogaLayout } from '../../../src/wasm/layout.ts';
import { createDrawing, loadFont, type Drawing } from './shared.ts';
import { createScene } from './scene.tsx';

export interface RootsOptions {
  count: number;
  /** One context, font and layout module for every root. Each root's own canvas receives a finished bitmap. */
  shared: boolean;
  frames: number;
  /** This root's component throws at this step. */
  throwAt?: { root: number; step: number };
  /** Lose the first context at this step, and do not restore it. */
  loseAt?: number;
}
const size = { width: 1000, height: 700, scale: 2 };

export async function runRoots({ count, shared, frames, throwAt, loseAt }: RootsOptions) {
  document.body.replaceChildren();
  const started = performance.now();
  const font = await loadFont();
  let lost = 0;
  const errors: number[] = [];
  const contexts: Drawing[] = [];
  const open = async (canvas: HTMLCanvasElement | OffscreenCanvas) => {
    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      lost++;
    });
    const drawing = await createDrawing(canvas, font);
    contexts.push(drawing);
    return drawing;
  };
  const common = shared
    ? { drawing: await open(new OffscreenCanvas(1, 1)), layout: await YogaLayout.load(defaultAssets.layout) }
    : undefined;
  const roots = [];
  for (let index = 0; index < count; index++) {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:240px;height:168px';
    document.body.append(canvas);
    const target = common ? canvas.getContext('bitmaprenderer') : null;
    const drawing = common?.drawing ?? (await open(canvas));
    const fonts = new FontBook();
    fonts.add(drawing.face);
    const scene = createScene('telemetry');
    let step = 0;
    const App = scene.App;
    const root = createPortableUI({
      host: createHeadlessHost(size),
      renderer: drawing.batch,
      layout: common?.layout ?? (await YogaLayout.load(defaultAssets.layout)),
      fonts,
      onError: () => errors.push(index),
    });
    function Failing(): never {
      throw new Error('This application failed');
    }
    root.render(createElement(App));
    roots.push({
      frame() {
        step++;
        if (throwAt && throwAt.root === index && throwAt.step === step) root.render(createElement(Failing));
        scene.advance();
        drawing.clear();
        try {
          root.frame(performance.now());
        } catch {
          errors.push(index);
        }
        if (target && 'canvas' in drawing.gl) {
          const surface = drawing.gl.canvas;
          if (surface instanceof OffscreenCanvas && !drawing.gl.isContextLost())
            target.transferFromImageBitmap(surface.transferToImageBitmap());
        }
      },
      canvas,
    });
  }
  await new Promise((done) => setTimeout(done, 0));
  for (const root of roots) root.frame();
  const startup = performance.now() - started;
  const costs: number[] = [];
  const extension = loseAt ? contexts[0]?.gl.getExtension('WEBGL_lose_context') : undefined;
  for (let frame = 1; frame <= frames; frame++) {
    await new Promise(requestAnimationFrame);
    if (frame === loseAt) extension?.loseContext();
    const start = performance.now();
    for (const root of roots) root.frame();
    costs.push(performance.now() - start);
  }
  let rebuildMs: number | undefined;
  if (loseAt) {
    // What recovery costs at least: another context with its program and font texture.
    const start = performance.now();
    (await createDrawing(new OffscreenCanvas(1, 1), font)).gl.finish();
    rebuildMs = performance.now() - start;
  }
  costs.sort((a, b) => a - b);
  // A blank canvas is transparent; a drawn one has the scene's opaque background.
  const probe = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  await new Promise(requestAnimationFrame);
  let blank = 0;
  for (const root of roots) {
    root.frame();
    probe?.clearRect(0, 0, 1, 1);
    probe?.drawImage(root.canvas, 40, 1380, 1, 1, 0, 0, 1, 1);
    if (!probe?.getImageData(0, 0, 1, 1).data[3]) blank++;
  }
  return {
    count,
    shared,
    startup,
    frameMs: costs[Math.floor(costs.length / 2)],
    contexts: contexts.length,
    contextsLost: lost,
    blank,
    rebuildMs,
    errors: [...new Set(errors)],
    fontTextureBytes: contexts.length * (contexts[0]?.face.texture.bytes ?? 0),
  };
}
