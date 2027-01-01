/** What crosses to the compositor. A commit carries a layer frame and the motion that starts with it. */
export interface Spring {
  layer: number;
  property: number;
  from: number;
  target: number;
  /** Absent for a change that applies at once. */
  response?: number;
  damping: number;
}
export interface Region {
  layer: number;
  limit: number;
}
export type ToCompositor =
  | {
      type: 'start';
      canvas: OffscreenCanvas;
      width: number;
      height: number;
      wasm: string;
      shaders: { vertex: string; fragment: string };
      atlas: Blob;
      /** Layer properties to include in each report. */
      watch: Watch[];
      /** Sample motion this many milliseconds past the frame's time. */
      lead: number;
      /** What wakes the compositor: the browser's animation frames, or a timer that aims for 60 a second. */
      pace: Pace;
    }
  | { type: 'commit'; id: number; commands: Float32Array; springs: Spring[]; regions: Region[]; at: number }
  | { type: 'follow'; buffer: SharedArrayBuffer }
  /** Starts once commit `id` has arrived through shared memory. */
  | { type: 'motion'; id: number; springs: Spring[]; regions: Region[]; at: number }
  | { type: 'watch'; watch: Watch[] }
  | { type: 'fling'; layer: number; velocity: number; at: number }
  | { type: 'scroll'; layer: number; delta: number; at: number }
  /** Moves a layer's pixels to a canvas of its own, which the browser moves with the element over it. */
  | { type: 'adopt'; layer: number; canvas: OffscreenCanvas; x: number; y: number }
  /** Draws the scene at a chosen time and returns its pixels. */
  | { type: 'capture'; at: number };
export type Pace = 'frames' | 'timer';
export interface Watch {
  layer: number;
  property: number;
}
export interface Report {
  type: 'report';
  /** The last commit this frame draws. */
  commit: number;
  /** The time the frame's motion was sampled at, and when its commands were submitted. Epoch milliseconds. */
  sampled: number;
  submitted: number;
  ms: number;
  values: number[];
  quads: number;
  draws: number;
  skipped: number;
}
export type FromCompositor = { type: 'ready' } | { type: 'adopted' } | Report | { type: 'pixels'; pixels: Uint8Array };
