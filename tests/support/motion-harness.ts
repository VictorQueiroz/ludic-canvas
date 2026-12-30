import { act, type ReactNode } from 'react';
import {
  createHeadlessHost,
  createPortableUI,
  DRAW_COMMAND_STRIDE,
  type DrawFrame,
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

interface MotionHarnessOptions {
  width?: number;
  height?: number;
  scale?: number;
  start?: number;
  reducedMotion?: boolean;
  blankImages?: boolean;
}

// React has a single act queue. Keep the testing flag scoped to that queue.
let flushing = false;
async function commit(update: () => unknown) {
  if (flushing) throw new Error('Await one React flush before starting another');
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  flushing = true;
  try {
    env.IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => {
      await update();
    });
  } finally {
    if (previous === undefined) delete env.IS_REACT_ACT_ENVIRONMENT;
    else env.IS_REACT_ACT_ENVIRONMENT = previous;
    flushing = false;
  }
}

/** A real portable root and recording renderer. Only layout, font metrics and time are fixtures. */
export function createMotionHarness(options: MotionHarnessOptions = {}) {
  const clock = new ManualClock(options.start);
  const host = createHeadlessHost(
    { width: options.width ?? 400, height: options.height ?? 300, scale: options.scale ?? 1 },
    { clock },
  );
  const renderer = new RecordingRenderer();
  const layout = new FixedLayout();
  const errors: unknown[] = [];
  const root = createPortableUI({
    host,
    renderer,
    layout,
    fonts: fixedFonts(),
    images: options.blankImages
      ? { bytes: 0, get: () => undefined, tick() {}, invalidate() {}, dispose() {}, async preload() {} }
      : undefined,
    reducedMotion: options.reducedMotion,
    onError: (error) => errors.push(error),
  });
  function check() {
    if (errors.length) throw errors.shift();
  }
  function frame() {
    check();
    host.tick();
    const info = root.frame();
    check();
    if (!info.width || !info.height) throw new Error('Cannot sample a suspended surface');
    return renderer.frame;
  }
  async function flush(update: () => unknown = () => {}) {
    await commit(update);
    const drawing = frame();
    // onLayout callbacks and their error reports are delivered as microtasks.
    await Promise.resolve();
    check();
    return drawing;
  }
  function at(time: number) {
    clock.set(time);
    return frame();
  }
  return {
    clock,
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
