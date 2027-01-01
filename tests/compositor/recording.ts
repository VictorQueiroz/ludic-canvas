// Writes the scenes as messages for native/compositor/recording.cpp.
import { Font } from '../../src/gfx/font.ts';
import { RecordingRenderer } from '../../src/platform/commands.ts';
import type { TextureResource } from '../../src/platform/contracts.ts';
import { atlas, pen, photo, scenes, size, type Assets, type Pixels } from './scenes.ts';

/** A font with an atlas but no characters: the scenes place its one glyph themselves. */
export function createAssets<Texture extends TextureResource>(texture: (pixels: Pixels) => Texture): Assets {
  const font = new Font(
    'body',
    0,
    {
      atlas: { distanceRange: 4, size: 32, width: atlas.width, height: atlas.height, yOrigin: 'top' },
      metrics: { emSize: 1, lineHeight: 1, ascender: -1, descender: 0 },
      // Every font needs these two.
      glyphs: [' ', '?'].map((character) => ({ unicode: character.charCodeAt(0), advance: 1 })),
    },
    texture(atlas),
  );
  return { photo: texture(photo), font };
}

const still = { x: 0, y: 0, scale: 1, opacity: 1 };
const code = { image: 1, commit: 2, fling: 3, present: 4 };
const property = { translateX: 9 };

export function record(): Float32Array {
  const words: number[] = [];
  const ids = new Map<unknown, number>();
  const assets = createAssets((pixels) => {
    const handle = {};
    ids.set(handle, ids.size + 1);
    words.push(code.image, ids.size, pixels.width, pixels.height, ...pixels.data);
    return { handle, width: pixels.width, height: pixels.height, bytes: pixels.data.length };
  });
  const layer = 1;
  for (const [index, { time = 0, place = still, paint, motion }] of scenes.entries()) {
    const renderer = new RecordingRenderer({ version: 2, surfaceTreatments: true, arcs: true });
    renderer.begin(size, size, time / 1000);
    renderer.openLayer?.(layer, {
      ...{ x: place.x, y: place.y, w: size, h: size, anchorX: 0, anchorY: 0, opacity: place.opacity },
      ...{ translateX: 0, translateY: 0, scaleX: place.scale, scaleY: place.scale, rotation: 0 },
      ...{ cornerRadius: 0, clip: false },
    });
    paint(renderer, assets, pen(still));
    renderer.closeLayer?.();
    renderer.end();
    const { commands, resources } = renderer.frame;
    const spring = motion?.x;
    words.push(code.commit, index + 1, 0, size, size, resources.length);
    for (const resource of resources) words.push(ids.get(resource.handle) ?? 0);
    words.push(spring ? 1 : 0);
    if (spring)
      words.push(layer, property.translateX, spring.from, spring.target, spring.response, spring.dampingFraction);
    words.push(motion?.scroll ? 1 : 0);
    if (motion?.scroll) words.push(layer, motion.scroll.limit);
    words.push(commands.length, ...commands);
    if (motion?.scroll) words.push(code.fling, layer, motion.scroll.velocity, 0);
    words.push(code.present, time);
    renderer.dispose();
  }
  return Float32Array.from(words);
}
