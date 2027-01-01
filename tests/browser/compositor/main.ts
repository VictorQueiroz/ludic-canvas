import { connectCompositor, CompositorUnsupported, type Link } from '../../../src/browser/compositor/link.ts';
import type { Commit } from '../../../src/browser/compositor/messages.ts';
import { RecordingRenderer } from '../../../src/platform/commands.ts';
import type { LayerAnimation, Rgba } from '../../../src/platform/contracts.ts';

// Drives the worker by itself, without an interface above it.
const wasm = new URL('../../../assets/compositor.wasm', import.meta.url).href;
const log: string[] = [];
const frames: { time: number; at: number }[] = [];
let link: Link | undefined;
let sequence = 0;

/** One 20 by 20 square in a layer, and an image beside it if there is one. A faded layer holds two squares. */
function commands(color: Rgba, x: number, image: boolean, opacity: number) {
  const renderer = new RecordingRenderer({ version: 2 });
  renderer.begin(200, 100, 0);
  renderer.openLayer?.(7, {
    ...{ x: 0, y: 0, w: 20, h: 20, anchorX: 0, anchorY: 0, opacity, translateX: x, translateY: 0 },
    ...{ scaleX: 1, scaleY: 1, rotation: 0, cornerRadius: 0, clip: false },
  });
  renderer.rect(0, 0, 20, 20, color);
  if (opacity < 1) renderer.rect(0, 0, 20, 20, color);
  renderer.closeLayer?.();
  if (image) renderer.image({ handle: {}, width: 1, height: 1, bytes: 4 }, 0, 50, 20, 20, [0, 0, 1, 1], [1, 1, 1, 1]);
  renderer.end();
  return renderer.frame.commands.slice();
}

const controls = {
  log,
  frames,
  async connect({ software = true, module = wasm } = {}) {
    let canvases = 0;
    const surface = () => {
      canvases++;
      const canvas = document.createElement('canvas');
      document.body.append(canvas);
      return canvas;
    };
    const presented = (time: number, at: number) => frames.push({ time, at });
    try {
      link = await connectCompositor(
        surface,
        { module, software, presented },
        {
          results: (results) => log.push(...results.map(({ type }) => type)),
          lost: () => log.push('lost'),
          restored: () => log.push('restored'),
          prepared: (id) => log.push(`prepared ${id}`),
          dropped: (id) => log.push(`dropped ${id}`),
          tiled: ({ tiles }) => log.push(`tiled ${tiles.join()}`),
          tilesDropped: (token) => log.push(`tiles dropped ${token}`),
          failed: (error) => log.push(`failed: ${error.message}`),
        },
      );
      return { canvases, reason: undefined, maxTextureSize: link.maxTextureSize };
    } catch (error) {
      if (!(error instanceof CompositorUnsupported)) throw error;
      return { canvases, reason: error.reason };
    }
  },
  async image(id: number, color: string) {
    const canvas = new OffscreenCanvas(1, 1);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No 2D context');
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const bitmap = canvas.transferToImageBitmap();
    link?.send({ type: 'bitmap', id, bitmap, premultiply: true }, [bitmap]);
  },
  commit({ x = 0, image, animations = [], color = [1, 0, 0, 1], opacity = 1 }: CommitOptions = {}) {
    const message: Commit = {
      ...{ type: 'commit', sequence: ++sequence, base: 0, time: performance.now() },
      ...{ width: 200, height: 100, physicalWidth: 200, physicalHeight: 100 },
      commands: commands(color, x, image !== undefined, opacity),
      images: image === undefined ? [] : [image],
      animations,
      scrolls: [],
    };
    link?.send(message, [message.commands.buffer]);
  },
  send: (message: Parameters<Link['send']>[0]) => link?.send(message),
  close: () => link?.close(),
  now: () => performance.now(),
  /** Keeps the page's thread busy. */
  block(ms: number) {
    const end = performance.now() + ms;
    while (performance.now() < end);
  },
};
interface CommitOptions {
  x?: number;
  image?: number;
  animations?: LayerAnimation[];
  color?: Rgba;
  opacity?: number;
}
declare global {
  interface Window {
    worker: typeof controls;
  }
}
window.worker = controls;
