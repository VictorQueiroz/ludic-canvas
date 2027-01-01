import type { Submission } from './frames.ts';

export const now = () => performance.timeOrigin + performance.now();
export const cell = (id: number) => ({ left: 4 * (id % 64), top: 95 + 3 * Math.floor(id / 64) });

// A second, coarse marker disambiguates near-identical poses and playback restarts.
// Each realm gets half the grid. Only installed in disposable benchmark realms.
export function observe(
  proto: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  worker: boolean,
  log: (sample: Submission) => void,
) {
  const fill = proto.fillRect;
  let count = 0;
  proto.fillRect = function (left, top, width, height) {
    fill.call(this, left, top, width, height);
    if (width !== 16) return;
    if (count >= 512) throw new Error('Marker grid exhausted');
    const id = count++ + (worker ? 512 : 0);
    const x = this.getTransform().e;
    const marker = cell(id);
    fill.call(this, marker.left - x, marker.top - 50, 4, 3);
    log({ id, x, at: now() });
  };
}
