import type { LayerAnimation } from '../../platform/contracts.ts';
import type { DrawFrame } from '../../platform/commands.ts';
import type { LayerField } from '../../platform/draw-ops.ts';

// The TypeScript form of native/compositor/messages.hpp. Times are milliseconds on a clock that the
// application and its compositor share, and that starts near zero.

export type Axis = 'x' | 'y';
/** A layer whose translation on one axis is a scroll offset. It starts at the header's own translation. */
export interface ScrollRegion {
  layer: number;
  axis: Axis;
  limit: number;
}
/** One picture and the motion that starts with it. They apply together or not at all. */
export interface Commit extends Pick<DrawFrame, 'width' | 'height' | 'physicalWidth' | 'physicalHeight' | 'commands'> {
  type: 'commit';
  /** Rises with every commit, from 1. */
  sequence: number;
  /** The commit that layer references mean. Zero stands alone, and holds every layer in full. */
  base: number;
  time: number;
  /** Image ids, in the order of the commands' image slots. */
  images: readonly number[];
  animations: readonly LayerAnimation[];
  /** All regions of this picture. One that is missing ends, with its motion. */
  scrolls: readonly ScrollRegion[];
}
/** Premultiplied RGBA for later commits, from the top left, or a texture that already holds it. */
export interface AddImage {
  type: 'image';
  id: number;
  width: number;
  height: number;
  source: Uint8Array | WebGLTexture;
}
/** No later commit names this image in full. Pictures that already show it keep it. */
export interface ReleaseImage {
  type: 'release';
  id: number;
}
interface ScrollInput {
  layer: number;
  axis: Axis;
  time: number;
}
/** Input for a region that a commit has just removed has no effect. */
export type Input =
  | (ScrollInput & { type: 'scroll-by'; distance: number })
  | (ScrollInput & { type: 'scroll-to'; offset: number })
  /** Pixels per second. */
  | (ScrollInput & { type: 'fling'; velocity: number })
  | { type: 'reduce-motion'; enabled: boolean; time: number };
/** Leaves layers out of the picture from now on, because they show on surfaces of their own. */
export interface Omit {
  type: 'omit';
  layers: readonly number[];
}
/** A part of a layer, in its own coordinates, with `scale` pixels for each pixel of the picture. */
export interface Part {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}
/** Draws part of a layer alone at the top left of the surface, without its placement and opacity. The surface
 * shows it until the next `Present`. Nothing happens if there is no such layer. */
export interface Capture extends Part {
  type: 'capture';
  layer: number;
  time: number;
}
/** Draws a picture once, at the top left of the surface, for a host that keeps its pixels elsewhere. It takes the
 * place of the retained picture as a `Capture` does, and nothing builds on it. A result refuses sequence zero if
 * it cannot be read. */
export interface Sketch {
  type: 'sketch';
  picture: Pick<Commit, 'time' | 'images' | 'commands' | 'width' | 'height' | 'physicalWidth' | 'physicalHeight'>;
}
/** Show the state at a time. */
export interface Present {
  type: 'present';
  time: number;
}
export type Message = Commit | AddImage | ReleaseImage | Input | Omit | Capture | Sketch | Present;

export type Result =
  | { type: 'accepted'; sequence: number }
  /** Nothing of this commit applied. Every commit built on it is refused too, until one with base zero. */
  | { type: 'refused'; sequence: number; reason: number }
  | {
      type: 'moved';
      phase: 'started' | 'completed' | 'interrupted';
      layer: number;
      property: LayerField;
      id: number;
      value: number;
      velocity: number;
    }
  /** A region changed course, or came to rest. These values give its offset at every later time. */
  | { type: 'scrolled'; layer: number; axis: Axis; offset: number; velocity: number; time: number; moving: boolean }
  /** The graphics context is gone or never worked. Nothing more will be drawn. */
  | { type: 'failed' };
