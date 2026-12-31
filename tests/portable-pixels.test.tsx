import { expect, test, vi } from 'vitest';
import { DrawOp, Image, type PortableImages, type TextureResource } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';

const pixels = Uint8Array.of(255, 0, 0, 127, 0, 255, 0, 255);
const picture = (src: string) => <Image src={src} style={{ width: 24, height: 12 }} />;

test('tracks live pictures independently of already submitted frames', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ blankImages: true, retainFrame: true });
  const other = createMotionHarness({ blankImages: true });
  onTestFinished(ui.destroy);
  onTestFinished(other.destroy);
  const id = ui.root.createImage(pixels, 2, 1);
  const second = other.root.createImage(pixels, 2, 1);
  expect(second).not.toBe(id);
  expect(ui.pictures.get(id)).toMatchObject({ width: 2, height: 1, bytes: 8 });
  expect(ui.root.frame().textureBytes).toBe(8);
  const frame = await ui.render(picture(id));
  expect(commands(frame, DrawOp.Image)).toHaveLength(1);
  expect(frame.resources[0]).toBe(ui.pictures.get(id));
  expect(ui.advance(1)).toBe(frame);
  expect((await other.render(picture(id))).resources).toHaveLength(0);
  other.root.releaseImage(id);
  expect(other.pictures.has(second)).toBe(true);
  ui.root.invalidateImages();
  expect(ui.pictures.has(id)).toBe(true);
  ui.root.releaseImage(id);
  ui.root.releaseImage(id);
  expect(ui.pictures.size).toBe(0);
  expect(ui.advance(1).resources).toHaveLength(0);
  expect(ui.root.frame().textureBytes).toBe(0);
  expect(frame.resources[0]).toMatchObject({ width: 2, height: 1 });
  other.destroy();
  expect(other.pictures.size).toBe(0);
  other.root.releaseImage(second);
  expect(() => other.root.createImage(pixels, 2, 1)).toThrow(/destroyed/);
});

test('validates input before calling a paired pixel provider and handles unsupported roots', ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  expect(() => ui.root.createImage(pixels, 2, 1)).toThrow(/pixel images/);
  ui.root.releaseImage('asset');
  const create = vi.fn(() => 'pixel');
  const images: PortableImages = {
    bytes: 0,
    get: () => undefined,
    tick() {},
    async preload() {},
    invalidate() {},
    dispose() {},
    create,
  };
  const unsupported = createMotionHarness({ images });
  onTestFinished(unsupported.destroy);
  expect(() => unsupported.root.createImage(pixels, 2, 1)).toThrow(/pixel images/);
  const paired = createMotionHarness({ images: { ...images, release() {} } });
  onTestFinished(paired.destroy);
  for (const [width, height] of [
    [0, 2],
    [1, 1],
    [-1, -2],
    [0.5, 4],
    [Infinity, 1],
  ] as const)
    expect(() => paired.root.createImage(pixels, width, height)).toThrow(/RGBA/);
  // An untyped caller can still pass canvas pixels directly.
  expect(() => {
    Reflect.apply(paired.root.createImage, paired.root, [new Uint8ClampedArray(pixels), 2, 1]);
  }).toThrow(/RGBA/);
  expect(create).not.toHaveBeenCalled();
});

test('releases only owned uploads, preserves provider receivers and wakes retained frames', async ({
  onTestFinished,
}) => {
  const live = new Map<string, TextureResource>();
  const images: PortableImages = {
    bytes: 0,
    revision: 0,
    get: (id) => live.get(id),
    tick() {},
    async preload() {},
    invalidate() {},
    create(input, width, height) {
      expect(this).toBe(images);
      expect(input).toEqual(pixels);
      live.set('uploaded', { handle: 2, width, height, bytes: input.length });
      return 'uploaded';
    },
    release: vi.fn(function (this: PortableImages, id: string) {
      expect(this).toBe(images);
      live.delete(id);
    }),
    dispose: vi.fn(() => live.clear()),
  };
  const ui = createMotionHarness({ retainFrame: true, images });
  onTestFinished(ui.destroy);
  const before = await ui.render(picture('uploaded'));
  expect(before.resources).toHaveLength(0);
  const id = ui.root.createImage(pixels, 2, 1);
  const after = ui.advance(1);
  expect(after.resources[0]).toBe(live.get(id));
  expect(ui.advance(1)).toBe(after);
  ui.root.releaseImage('asset');
  ui.root.releaseImage(id);
  ui.root.releaseImage(id);
  expect(images.release).toHaveBeenCalledExactlyOnceWith(id);
  expect(ui.advance(1).resources).toHaveLength(0);
  ui.destroy();
  ui.root.releaseImage(id);
  expect(images.dispose).toHaveBeenCalledTimes(1);
  expect(images.release).toHaveBeenCalledTimes(1);
});
