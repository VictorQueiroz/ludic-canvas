import type { RenderContext } from '../platform/contracts.ts';
import type { PresentationSize } from '../runtime/presentation.ts';

/** One canvas in a region that the browser scrolls. */
export interface Tile {
  readonly canvas: HTMLCanvasElement;
  /** In device pixels. */
  width: number;
  height: number;
  /** What it shows is out of date. */
  stale: boolean;
  /** It has pixels, and they are on the screen. */
  shown: boolean;
}
export interface TileContent {
  /** In whole device pixels, and before they were rounded up. */
  width: number;
  height: number;
  exact: { width: number; height: number };
  time: number;
  /** The renderer of the root's own picture, between two frames. */
  batch: RenderContext;
  paint(batch: RenderContext): void;
}
export interface TileStats {
  drawCalls: number;
  submittedQuads: number;
  copyCallMs: number;
}
/** Draws the tiles of one root. */
export interface TileRaster {
  /** Changes when tiles drawn before may be wrong. */
  readonly generation: number;
  /** Draws elsewhere, and is done later. A stale tile keeps its pixels until the new ones are ready. */
  readonly apart: boolean;
  draw(content: TileContent, old: Tile | undefined, stats: TileStats): Tile;
  /** Called after the tiles of a frame, if there were any. */
  finish(size: PresentationSize): void;
  /** `gone` is called once the root's own picture has been on the screen without these tiles. */
  release(tiles: Iterable<Tile>, gone?: () => void): void;
}

/** Draws on the root's own canvas, before its picture, and copies the pixels. */
export class PageTiles implements TileRaster {
  readonly generation = 0;
  readonly apart = false;
  readonly #gl: WebGLRenderingContext;
  readonly #clear: () => void;
  constructor(gl: WebGLRenderingContext, clear: () => void) {
    this.#gl = gl;
    this.#clear = clear;
  }

  draw({ width, height, exact, time, batch, paint }: TileContent, _: Tile | undefined, stats: TileStats): Tile {
    const gl = this.#gl;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const tile = { canvas, width, height, stale: false, shown: true };
    try {
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Native scrolling requires Canvas 2D tile presentation');
      gl.viewport(0, 0, width, height);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      batch.begin(exact.width, exact.height, time, width, height);
      try {
        paint(batch);
      } finally {
        batch.end();
      }
      stats.drawCalls += batch.drawCalls;
      stats.submittedQuads += batch.submittedQuads;
      const started = performance.now();
      // Same-task capture of the bottom-left WebGL viewport, using HTML top-left image coordinates.
      context.drawImage(gl.canvas, 0, gl.canvas.height - height, width, height, 0, 0, width, height);
      stats.copyCallMs += performance.now() - started;
      return tile;
    } catch (error) {
      this.release([tile]);
      throw error;
    }
  }
  finish({ width, height }: PresentationSize) {
    const gl = this.#gl;
    gl.viewport(0, 0, width, height);
    gl.disable(gl.SCISSOR_TEST);
    this.#clear();
  }
  release(tiles: Iterable<Tile>, gone?: () => void) {
    for (const { canvas } of tiles) {
      canvas.remove();
      canvas.width = canvas.height = 0;
    }
    gone?.();
  }
}
