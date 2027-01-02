// The scenes as messages for native/compositor.
import type { Message } from '../../src/browser/compositor/messages.ts';
import { encode } from '../../src/browser/compositor/wire.ts';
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

/** Every scene as messages, and a commit's sequence tells which. */
export function record(): Message[] {
  const messages: Message[] = [];
  const ids = new Map<unknown, number>();
  const assets = createAssets(({ width, height, data }) => {
    const handle = {};
    ids.set(handle, ids.size + 1);
    messages.push({ type: 'image', id: ids.size, width, height, source: data });
    return { handle, width, height, bytes: data.length };
  });
  const layer = 1;
  for (const [index, { time = 0, place = still, paint, motion }] of scenes.entries()) {
    const renderer = new RecordingRenderer({ version: 2, surfaceTreatments: true, effects: true, arcs: true });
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
    messages.push({
      ...{ type: 'commit', sequence: index + 1, base: 0, time: 0, commands: commands.slice() },
      ...{ width: size, height: size, physicalWidth: size, physicalHeight: size },
      images: resources.map(({ handle }) => ids.get(handle) ?? 0),
      animations: spring
        ? [
            {
              ...{ layer, property: 'translateX', from: spring.from, target: spring.target, id: 1 },
              spec: { type: 'spring', response: spring.response, dampingFraction: spring.dampingFraction },
            },
          ]
        : [],
      scrolls: motion?.scroll ? [{ layer, axis: 'y', limit: motion.scroll.limit }] : [],
    });
    if (motion?.scroll) messages.push({ type: 'fling', layer, axis: 'y', velocity: motion.scroll.velocity, time: 0 });
    messages.push({ type: 'present', time });
    renderer.dispose();
  }
  return messages;
}

/** The file that native/compositor/capture.cpp reads. */
export function pack(messages: readonly Message[]): Uint8Array[] {
  return messages.flatMap((message) => {
    const { fields, commands = new Float32Array(), pixels = new Uint8Array() } = encode(message);
    return [
      new Uint8Array(Uint32Array.of(fields.length, commands.length, pixels.length).buffer),
      new Uint8Array(Float64Array.from(fields).buffer),
      new Uint8Array(Float32Array.from(commands).buffer),
      pixels,
    ];
  });
}
