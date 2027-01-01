import { CommandRenderer, type CommandRendererOptions, type DrawFrame } from '../../platform/commands.ts';
import type { TextureResource } from '../../platform/contracts.ts';
import type { Tile, TileContent, TileRaster, TileStats } from '../native-tiles.ts';
import type { ToWorker } from './protocol.ts';

/** Writes pictures for the worker, and says what it leaves out. */
export class PictureRenderer extends CommandRenderer {
  readonly #missing: (feature: string) => void;
  constructor(
    submit: (frame: DrawFrame) => void,
    missing: (feature: string) => void,
    options: Pick<CommandRendererOptions, 'motion'> = {},
  ) {
    super(submit, { version: 2, surfaceTreatments: true, arcs: true, ...options });
    this.#missing = missing;
  }
  innerGlow() {
    this.#missing('innerGlow');
  }
  backdrop() {
    this.#missing('backdropBlur');
  }
}

interface WorkerTile extends Tile {
  readonly id: number;
}
type Message = Extract<ToWorker, { type: 'tile' | 'drop-tiles' }>;
interface Options {
  send: (message: Message, transfer?: Transferable[]) => void;
  imageIds: (resources: readonly TextureResource[]) => number[];
  missing: (feature: string) => void;
  /** Tiles are on the screen. */
  changed: () => void;
}

/** Has the worker draw the tiles of native scrollers, each on a canvas of its own. */
export class CompositorTiles implements TileRaster {
  readonly apart = true;
  generation = 0;
  readonly #options: Options;
  readonly #tiles = new Map<number, WorkerTile>();
  readonly #gone = new Map<number, () => void>();
  #ids = 0;
  constructor(options: Options) {
    this.#options = options;
  }

  draw({ width, height, exact, time, paint }: TileContent, old: Tile | undefined, stats: TileStats): Tile {
    const { send, imageIds, missing } = this.#options;
    const sent: DrawFrame[] = [];
    // Nothing is left from the tile before, so every layer is written in full.
    const batch = new PictureRenderer((frame) => sent.push(frame), missing);
    batch.begin(exact.width, exact.height, time, width, height);
    try {
      paint(batch);
    } finally {
      batch.end();
    }
    stats.drawCalls += batch.drawCalls;
    stats.submittedQuads += batch.submittedQuads;
    const known = old && this.#tiles.get(this.#idOf(old));
    const tile = known ?? this.#create(width, height);
    Object.assign(tile, { width, height, stale: false });
    const canvas = known ? undefined : tile.canvas.transferControlToOffscreen();
    const transfer: Transferable[] = canvas ? [canvas] : [];
    for (const frame of sent) {
      const commands = frame.commands.slice();
      const images = imageIds(frame.resources);
      const size = { ...exact, physicalWidth: width, physicalHeight: height };
      const picture = { time: performance.now(), ...size, commands, images };
      const message = { type: 'tile', id: tile.id, turn: this.generation, picture } as const;
      send({ ...message, ...(canvas && { canvas }) }, [...transfer, commands.buffer]);
    }
    return tile;
  }
  finish() {}
  release(tiles: Iterable<Tile>, gone?: () => void) {
    const ids: number[] = [];
    for (const tile of tiles) {
      if (!gone) tile.canvas.remove();
      const id = this.#idOf(tile);
      if (this.#tiles.delete(id)) ids.push(id);
    }
    const token = gone ? ++this.#ids : 0;
    if (gone) this.#gone.set(token, gone);
    if (gone || ids.length) this.#options.send({ type: 'drop-tiles', tiles: ids, token });
  }
  /** The worker has drawn these. Some browsers show the first pixels of a canvas only once the page has painted. */
  drawn(ids: readonly number[]) {
    const first = ids.flatMap((id) => this.#tiles.get(id) ?? []).filter(({ shown }) => !shown);
    if (!first.length) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        for (const tile of first) tile.shown = true;
        this.#options.changed();
      }),
    );
  }
  /** A picture without these tiles was drawn. The two reach the screen together at best, so wait a little. */
  dropped(token: number) {
    const gone = this.#gone.get(token);
    this.#gone.delete(token);
    if (gone) requestAnimationFrame(gone);
  }
  /** What is under way may never finish, and every tile has to be drawn again. */
  reset() {
    this.generation++;
    for (const gone of this.#gone.values()) gone();
    this.#gone.clear();
  }

  #idOf(tile: Tile) {
    return 'id' in tile && typeof tile.id === 'number' ? tile.id : 0;
  }
  #create(width: number, height: number): WorkerTile {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const tile = { id: ++this.#ids, canvas, width, height, stale: false, shown: false };
    this.#tiles.set(tile.id, tile);
    return tile;
  }
}
