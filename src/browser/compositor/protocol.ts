import type { Commit, Input, Part, ReleaseImage, Result, Sketch } from './messages.ts';

/** From the page. Times are on the page's clock, `performance.now()`. */
export type ToWorker =
  /** Asks whether this browser can run the compositor in a worker. Nothing is given away yet. */
  | {
      type: 'open';
      /** Where the page loaded compositor.wasm from. */
      module: string;
      /** The page's `performance.timeOrigin`. */
      origin: number;
      /** Accept drawing without a graphics card. */
      software: boolean;
      /** Report every picture, for tests and measurements. */
      trace: boolean;
    }
  | { type: 'start'; canvas: OffscreenCanvas }
  /** `premultiply` applies alpha to pixels that may not have it applied yet. */
  | { type: 'bitmap'; id: number; bitmap: ImageBitmap; premultiply: boolean }
  | Commit
  | ReleaseImage
  | Input
  /** Shows a layer on a canvas of its own and then leaves it out of the picture. Sent again, without the canvas, to draw it anew. `live` draws it with every picture. */
  | { type: 'carry'; id: number; layer: number; part: Part; live: boolean; canvas?: OffscreenCanvas }
  /** The page shows that canvas, empty so far. Only now can it take the layer over without a gap. */
  | { type: 'hand-over'; id: number }
  /** Empties that canvas and puts the layer back. */
  | { type: 'drop'; id: number }
  /** Draws on a canvas of its own, which comes with the first picture. `turn` comes back with the answer. */
  | { type: 'tile'; id: number; turn: number; picture: Sketch['picture']; canvas?: OffscreenCanvas }
  /** Forgets those canvases. With a token, it answers after the next picture of the root. */
  | { type: 'drop-tiles'; tiles: readonly number[]; token: number }
  | { type: 'visible'; visible: boolean }
  | { type: 'ping' };

/** Why a root draws on the page's thread although it asked for the compositor. */
export type Unsupported =
  | 'no-worker'
  | 'no-offscreen-canvas'
  | 'no-animation-frames'
  | 'no-webgl2'
  | 'no-graphics-card'
  | 'worker-blocked'
  | 'worker-failed'
  | 'no-answer';

export type FromWorker =
  | { type: 'support'; reason: Unsupported }
  | { type: 'support'; reason?: undefined; maxTextureSize: number }
  /** The canvas can draw, at the start and after each lost context. It holds no image and no picture. */
  | { type: 'ready' }
  | { type: 'lost' }
  | { type: 'results'; results: Result[] }
  /** A new canvas has its size and its first, empty, pixels, and waits for `hand-over`. */
  | { type: 'prepared'; id: number }
  /** The picture holds the layer again. */
  | { type: 'dropped'; id: number }
  /** These canvases show what was sent, or a picture could not be read. */
  | { type: 'tiled'; turn: number; tiles: readonly number[]; refused?: number | undefined }
  | { type: 'tiles-dropped'; token: number }
  /** `time` is what the picture shows, `at` is when drawing it was done. */
  | { type: 'presented'; time: number; at: number }
  | { type: 'pong' };
