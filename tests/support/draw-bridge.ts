import type { DrawFrame, TextureResource } from '../../src/core.ts';
import { nativeCommands, type DrawBridge } from '../../src/platform/native-commands.ts';
import { nativeImages, type ImageBridge } from '../../src/platform/native-images.ts';
import { LayerSnapshots } from './layer-snapshots.ts';

/** A single native draw target, not a GUI or GPU emulator. The production
 * adapters convert textures to handles and negotiate protocol versions.
 * Only the receiver, pixel uploads and presentation timing are fixtures. */
export function captureDrawBridge(surface: number, drawVersion?: number) {
  const layers = new LayerSnapshots();
  const pictures = new Map<number, TextureResource>();
  let next = 0,
    submissions = 0;
  let wire: DrawFrame | undefined;
  const check = (id: number) => {
    if (id !== surface) throw new Error(`Expected surface ${surface}, received ${id}`);
  };
  const bridge: DrawBridge & ImageBridge = {
    drawVersion,
    loadImage() {
      throw new Error('Use uploaded pixels in this fixture');
    },
    createImage(id, pixels, width, height) {
      check(id);
      const image = { handle: ++next, width, height, bytes: pixels.length };
      pictures.set(image.handle, image);
      return image;
    },
    releaseImage(id, handle) {
      check(id);
      if (!pictures.delete(handle)) throw new Error('Released unknown pixel image');
    },
    submit(...args) {
      const [id, commands, handles, width, height, time, version] = args;
      check(id);
      wire = undefined;
      try {
        if (drawVersion === 2 ? args.length !== 7 || version !== 2 : args.length !== 6)
          throw new Error('Unexpected draw signature');
        const resources = handles.map((handle) => {
          const resource = pictures.get(handle);
          if (!resource) throw new Error(`Unregistered pixel image ${handle}`);
          return resource;
        });
        // The bridge sends draw dimensions only. This fixture models a 1:1 drawable.
        const frame: DrawFrame = {
          version: version ?? 1,
          time,
          width,
          height,
          physicalWidth: width,
          physicalHeight: height,
          commands: commands.slice(),
          resources,
        };
        layers.read(frame);
        wire = frame;
        submissions++;
      } catch (error) {
        layers.clear();
        throw error;
      }
    },
  };
  const images = nativeImages(surface, bridge, {});
  const renderer = nativeCommands(bridge, surface);
  return {
    renderer,
    images,
    layers,
    get pictures(): ReadonlyMap<number, TextureResource> {
      return pictures;
    },
    get submissions() {
      return submissions;
    },
    get wire() {
      return wire;
    },
    destroy() {
      renderer.dispose();
      images.dispose();
      layers.clear();
      wire = undefined;
    },
  };
}
