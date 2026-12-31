// Native scrolling with content drawn by the compositor's thread. The browser scrolls ordinary elements,
// so wheel, touch, keyboard and scrollbar input work while the page is busy, as far as tiles are ready.
import { list, listFieldRow } from './scene.tsx';
import type { FromTiles, ToTiles } from './tiles-worker.ts';

const scale = 2;
export async function openTiles(tileHeight: number, count: number) {
  const viewport = document.createElement('div');
  viewport.tabIndex = 0;
  viewport.style.cssText = `position:absolute;left:0;top:0;width:${list.width}px;height:${list.height}px;overflow-y:scroll;background:#ff0000`;
  const content = document.createElement('div');
  content.style.cssText = `position:relative;height:${list.row * list.rows}px`;
  viewport.append(content);
  document.body.replaceChildren(viewport);
  // A text field and its marker are ordinary content of the scroller.
  const marker = document.createElement('div');
  const input = document.createElement('input');
  const top = listFieldRow * list.row;
  marker.style.cssText = `position:absolute;z-index:1;left:16px;top:${top}px;width:16px;height:16px;background:#00ff00`;
  input.style.cssText = `position:absolute;z-index:1;left:44px;top:${top + 8}px;width:300px;background:transparent;color:#fff`;
  content.append(marker, input);
  const worker = new Worker(new URL('./tiles-worker.ts', import.meta.url), { type: 'module' });
  const post = (message: ToTiles, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
  const elements = Array.from({ length: count }, () => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = `position:absolute;left:0;width:${list.width}px;height:${tileHeight}px`;
    content.append(canvas);
    return canvas;
  });
  const surfaces = elements.map((canvas) => canvas.transferControlToOffscreen());
  const shown = new Array<number>(count).fill(-1);
  let drawn = 0;
  const wanted = () => {
    const first = Math.max(0, Math.floor((viewport.scrollTop + list.height / 2) / tileHeight - count / 2));
    for (let index = first; index < first + count; index++) {
      const slot = index % count;
      const canvas = elements[slot];
      if (shown[slot] === index || !canvas) continue;
      shown[slot] = index;
      canvas.style.visibility = 'hidden';
      canvas.style.top = `${index * tileHeight}px`;
      post({ type: 'draw', slot, top: index * tileHeight });
    }
  };
  worker.onmessage = ({ data }: MessageEvent<FromTiles>) => {
    const canvas = elements[data.slot];
    if (canvas && (shown[data.slot] ?? -1) * tileHeight === data.top) canvas.style.visibility = 'visible';
    drawn++;
  };
  post({ type: 'start', surfaces, width: list.width * scale, height: tileHeight * scale, scale }, surfaces);
  viewport.addEventListener('scroll', wanted, { passive: true });
  wanted();
  while (drawn < count) await new Promise((done) => setTimeout(done, 1));
  return viewport;
}
Object.assign(window, { openTiles });
