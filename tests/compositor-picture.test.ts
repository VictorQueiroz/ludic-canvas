import { expect, it } from 'vitest';
import { readLayers } from '../src/browser/compositor/picture.ts';
import type { LayerProperties } from '../src/platform/contracts.ts';
import { RecordingRenderer } from '../src/platform/commands.ts';
import { DRAW_COMMAND_STRIDE, DrawOp } from '../src/platform/draw-ops.ts';

const white = [1, 1, 1, 1] as const;
const layer = (more: Partial<LayerProperties> = {}) => ({
  ...{ x: 0, y: 0, w: 50, h: 50, anchorX: 0, anchorY: 0, opacity: 1, translateX: 0, translateY: 0 },
  ...{ scaleX: 1, scaleY: 1, rotation: 0, cornerRadius: 0, clip: false },
  ...more,
});
function picture(draw: (renderer: RecordingRenderer) => void) {
  const renderer = new RecordingRenderer({ version: 2, surfaceTreatments: true, effects: true });
  renderer.begin(400, 200, 0);
  draw(renderer);
  renderer.end();
  return renderer.frame.commands.slice();
}
/** A panel at 100, with another layer in it, and a bar drawn later. */
const panel = () =>
  picture((to) => {
    to.openLayer?.(1, layer({ translateX: 100 }));
    to.rect(0, 0, 60, 40, white);
    to.openLayer?.(2, layer({ translateX: 20 }));
    to.rect(0, 50, 60, 10, white);
    to.closeLayer?.();
    to.closeLayer?.();
    to.rect(300, 0, 10, 200, white);
  });

it('finds layers and how they nest', () => {
  expect([...readLayers(panel())]).toEqual([
    [1, [2]],
    [2, []],
  ]);
  expect(readLayers(picture(() => {})).size).toBe(0);
});

it('keeps the layers inside one that a later picture only names', () => {
  const commands = panel();
  const again = commands.slice(0, DRAW_COMMAND_STRIDE);
  again[0] = DrawOp.LayerReuse;
  const layers = readLayers(again, readLayers(commands));
  expect([...layers]).toEqual([
    [1, [2]],
    [2, []],
  ]);
  // And once more, from the picture that only named it.
  expect([...readLayers(again, layers)]).toEqual([...layers]);
});
