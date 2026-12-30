// A drawing the application repaints (charts, diagrams, animated figures) shown through the Image primitive.
// The root keeps the canvas as a live texture and re-uploads it in place, so changing it never flashes.
import { useLayoutEffect, useState, type DependencyList } from 'react';
import { useUIRoot } from './context.ts';
import type { LiveImage } from './platform/root-types.ts';

/** Paints in logical units: (0, 0) to (width, height), already scaled to the canvas's pixels and cleared. */
export type LiveDraw = (context: CanvasRenderingContext2D, width: number, height: number) => void;

/**
 * A live drawing's Image `src`. `draw` runs again whenever the size or `deps` change, onto a canvas at the
 * display's pixel ratio (at most `maxDpr`); the next frame shows the new pixels. Browser roots only.
 */
export function useLiveImage(
  width: number,
  height: number,
  draw: LiveDraw,
  deps: DependencyList,
  maxDpr = 2,
): string | undefined {
  const root = useUIRoot();
  if (![width, height, maxDpr].every((value) => Number.isFinite(value) && value > 0))
    throw new RangeError('Live image dimensions and pixel ratio must be positive and finite');
  const [live, setLive] = useState<{ image: LiveImage; canvas: HTMLCanvasElement }>();
  useLayoutEffect(() => {
    if (!root.createLiveImage) throw new Error('useLiveImage needs a browser root');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const image = root.createLiveImage(canvas);
    setLive({ image, canvas });
    return () => {
      image.dispose();
      canvas.width = canvas.height = 0;
    };
  }, [root]);
  const scale = Math.min(maxDpr, globalThis.devicePixelRatio || 1);
  useLayoutEffect(() => {
    if (!live) return;
    const { canvas, image } = live;
    const pixelWidth = Math.max(1, Math.round(width * scale));
    const pixelHeight = Math.max(1, Math.round(height * scale));
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Unable to allocate a 2D canvas for a live image');
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, pixelWidth, pixelHeight);
    context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
    context.save();
    try {
      draw(context, width, height);
    } finally {
      context.restore();
    }
    image.update();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's deps describe `draw`
  }, [live, width, height, scale, ...deps]);
  return live?.image.id;
}
