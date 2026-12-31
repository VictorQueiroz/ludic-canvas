import { act, type ReactNode } from 'react';
import {
  createHeadlessHost,
  createPortableUI,
  DRAW_COMMAND_STRIDE,
  type DrawFrame,
  type PortableUIOptions,
  type PortableImages,
  type TextureResource,
  type DrawOp,
  Font,
  FontBook,
  ManualClock,
  RecordingRenderer,
} from '../../src/core.ts';
import { FixedLayout } from './fixed-layout.ts';

// Every glyph uses the same 0.6 em advance. We only inspect commands, not pixels.
function fixedFonts() {
  const book = new FontBook();
  book.add(
    new Font(
      'default',
      0,
      {
        atlas: { width: 1, height: 1, size: 1, distanceRange: 1 },
        metrics: { emSize: 1, lineHeight: 1, ascender: -0.8, descender: 0.2 },
        glyphs: [
          { unicode: 32, advance: 0.6 },
          {
            unicode: 63,
            advance: 0.6,
            planeBounds: { left: 0, top: -0.8, right: 0.6, bottom: 0.2 },
            atlasBounds: { left: 0, top: 0, right: 1, bottom: 1 },
          },
        ],
      },
      { handle: 1, width: 1, height: 1, bytes: 4 },
    ),
  );
  return book;
}

/** Filter a captured frame by operation without interpreting a clip or glyph as a rectangle. */
export function commands(frame: DrawFrame, op: (typeof DrawOp)[keyof typeof DrawOp]) {
  const result: Float32Array[] = [];
  for (let i = 0; i < frame.commands.length; i += DRAW_COMMAND_STRIDE)
    if (frame.commands[i] === op) result.push(frame.commands.subarray(i, i + DRAW_COMMAND_STRIDE));
  return result;
}

interface MotionHarnessOptions extends Pick<
  PortableUIOptions,
  'observer' | 'retainFrame' | 'deferQuietPaint' | 'images' | 'presentation' | 'motion'
> {
  width?: number;
  height?: number;
  scale?: number;
  start?: number;
  reducedMotion?: boolean;
  blankImages?: boolean;
  nativeText?: PortableUIOptions['nativeText'];
  renderer?: RecordingRenderer;
  presentedValues?: import('../../src/core.ts').PlatformHost['presentedValues'];
  presentedTransforms?: import('../../src/core.ts').PlatformHost['presentedTransforms'];
}

// React has a single act queue. Keep the testing flag scoped to that queue.
let flushing = false;
async function withReactQueue<T>(run: () => Promise<T>) {
  if (flushing) throw new Error('Await one React flush before starting another');
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  flushing = true;
  try {
    env.IS_REACT_ACT_ENVIRONMENT = true;
    return await run();
  } finally {
    if (previous === undefined) delete env.IS_REACT_ACT_ENVIRONMENT;
    else env.IS_REACT_ACT_ENVIRONMENT = previous;
    flushing = false;
  }
}

let nextPicture = 1; // The fixed font already owns handle 1.
function blankImages(pictures: Map<string, TextureResource>): PortableImages {
  let revision = 0,
    bytes = 0;
  return {
    get revision() {
      return revision;
    },
    get bytes() {
      return bytes;
    },
    get: (id) => pictures.get(id),
    create(pixels, width, height) {
      const handle = ++nextPicture;
      const id = 'pixels:' + handle;
      pictures.set(id, { handle, width, height, bytes: pixels.length });
      bytes += pixels.length;
      revision++;
      return id;
    },
    release(id) {
      const image = pictures.get(id);
      if (!image) return;
      bytes -= image.bytes;
      pictures.delete(id);
      revision++;
    },
    tick() {},
    invalidate() {},
    async preload() {},
    dispose() {
      pictures.clear();
      bytes = 0;
    },
  };
}

/** A real portable root and recording renderer. Only layout, font metrics and time are fixtures. */
export function createMotionHarness(options: MotionHarnessOptions = {}) {
  const clock = new ManualClock(options.start);
  const host = createHeadlessHost(
    { width: options.width ?? 400, height: options.height ?? 300, scale: options.scale ?? 1 },
    { clock },
  );
  if (options.presentedValues) host.presentedValues = options.presentedValues;
  if (options.presentedTransforms) host.presentedTransforms = options.presentedTransforms;
  // A changed box queues its onLayout notification on the host. Repaint at the
  // same instant after React processes it, without ticking another host frame.
  let notified = false;
  const enqueue = host.scheduler.microtask;
  host.scheduler.microtask = (callback) => {
    notified = true;
    enqueue(callback);
  };
  const renderer = options.renderer ?? new RecordingRenderer();
  const layout = new FixedLayout();
  const errors: unknown[] = [];
  const fonts = options.nativeText ? new FontBook() : fixedFonts();
  const pictures = new Map<string, TextureResource>();
  const root = createPortableUI({
    host,
    renderer,
    layout,
    fonts,
    nativeText: options.nativeText,
    retainFrame: options.retainFrame,
    deferQuietPaint: options.deferQuietPaint,
    presentation: options.presentation,
    images: options.blankImages ? blankImages(pictures) : options.images,
    reducedMotion: options.reducedMotion,
    observer: options.observer,
    motion: options.motion,
    onError: (error) => errors.push(error),
  });
  function check() {
    if (errors.length) throw errors.shift();
  }
  function paint() {
    check();
    const info = root.frame();
    check();
    if (!info.width || !info.height) throw new Error('Cannot sample a suspended surface');
    return renderer.frame;
  }
  function frame() {
    host.tick();
    return paint();
  }
  function flush(update: () => unknown = () => {}) {
    return withReactQueue(async () => {
      await act(async () => {
        await update();
        host.tick();
      });
      for (let pass = 0; pass < 16; pass++) {
        notified = false;
        await act(async () => {
          paint();
        });
        check();
        if (!notified) return renderer.frame;
      }
      throw new Error('Layout notifications did not settle in 16 passes');
    });
  }
  function at(time: number) {
    clock.set(time);
    return frame();
  }
  return {
    clock,
    pictures: pictures as ReadonlyMap<string, TextureResource>,
    fonts,
    host,
    renderer,
    root,
    layout,
    errors,
    frame,
    flush,
    at,
    render: (element: ReactNode) => flush(() => root.render(element)),
    advance(milliseconds: number) {
      clock.advance(milliseconds);
      return frame();
    },
    sample: (times: readonly number[]) => times.map(at),
    destroy: () => root.destroy(),
  };
}

/** Paint each step at its absolute time. A render replaces the model before
 * painting, without inserting a sample at the interruption first. Repeating
 * the time records the presentation on both sides of a commit. */
export async function recordTransitions(
  ui: ReturnType<typeof createMotionHarness>,
  steps: readonly ({ time: number } & (
    { render?: ReactNode; action?: never } | { render?: never; action: () => unknown }
  ))[],
) {
  const frames: DrawFrame[] = [];
  for (const step of steps) {
    ui.clock.set(step.time);
    frames.push('render' in step ? await ui.render(step.render) : await ui.flush(step.action));
  }
  return frames;
}
