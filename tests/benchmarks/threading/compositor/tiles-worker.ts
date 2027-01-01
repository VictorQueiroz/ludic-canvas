import { list, listFieldRow } from './scene.tsx';

export type ToTiles =
  | { type: 'start'; surfaces: OffscreenCanvas[]; width: number; height: number; scale: number }
  | { type: 'draw'; slot: number; top: number };
export interface FromTiles {
  slot: number;
  top: number;
}
/** Canvas 2D keeps this page small. Only who draws and who scrolls is under test. */
let surfaces: OffscreenCanvas[] = [];
let scale = 1;
self.onmessage = ({ data }: MessageEvent<ToTiles>) => {
  if (data.type === 'start') {
    ({ surfaces, scale } = data);
    for (const surface of surfaces) {
      surface.width = data.width;
      surface.height = data.height;
    }
    return;
  }
  const surface = surfaces[data.slot];
  const context = surface?.getContext('2d');
  if (!surface || !context) return;
  context.setTransform(scale, 0, 0, scale, 0, -data.top * scale);
  const bottom = data.top + surface.height / scale;
  for (let row = Math.floor(data.top / list.row); row * list.row < bottom; row++) {
    context.fillStyle = row % 2 ? '#101a26' : '#142232';
    context.fillRect(0, row * list.row, list.width, list.row);
    context.fillStyle = '#d5e6f5';
    context.font = '16px system-ui';
    if (row === listFieldRow) {
      context.fillStyle = '#ff00ff';
      context.fillRect(0, row * list.row, 16, 16);
    } else context.fillText(`Row ${row}, a line of ordinary list text`, 12, row * list.row + 27);
    // A gray level for each row lets a recording be read back as a scroll position.
    context.fillStyle = `rgb(${row * 3} ${row * 3} ${row * 3})`;
    context.fillRect(list.width - 30, row * list.row, 10, list.row);
  }
  // Drawn pixels appear with this thread's next frame.
  requestAnimationFrame(() => self.postMessage({ slot: data.slot, top: data.top } satisfies FromTiles));
};
