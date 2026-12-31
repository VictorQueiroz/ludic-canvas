import { createRef } from 'react';
import { expect, test, vi } from 'vitest';
import {
  createHeadlessHost,
  createPortableUI,
  DrawOp,
  FontBook,
  Image,
  ManualClock,
  type NodeHandle,
} from '../src/core.ts';
import { captureDrawBridge } from './support/draw-bridge.ts';
import { FixedLayout } from './support/fixed-layout.ts';
import { commands } from './support/motion-harness.ts';
import { expectLayer } from './support/layer-snapshots.ts';
import { present } from '../src/present.ts';
import { capable, nth } from './support/narrow.ts';

const pixel = new Uint8Array([255, 0, 0, 255]);
const placement = {
  x: 0,
  y: 0,
  w: 12,
  h: 14,
  scaleX: 1,
  scaleY: 1,
  translateX: 0,
  translateY: 0,
  opacity: 1,
  anchorX: 0.5,
  anchorY: 0.5,
  rotation: 0,
  cornerRadius: 0,
  clip: false,
};

test('wire capture owns submitted commands and keeps nested image content after unregistering it', ({
  onTestFinished,
}) => {
  const target = captureDrawBridge(17, 2);
  onTestFinished(target.destroy);
  const { images, layers } = target;
  const r = capable(target.renderer, 'openLayer', 'closeLayer');
  const first = images.create(pixel, 1, 1);
  const second = images.create(pixel, 1, 1);
  const image = present(images.get(first, 1, 1), 'image');
  const other = present(images.get(second, 1, 1), 'image');
  const paint = (time: number) => {
    r.begin(100, 60, time);
    if (time) r.image(other, 0, 0, 4, 4, [0, 0, 1, 1], [1, 1, 1, 1]);
    r.openLayer(1, { ...placement, x: time });
    r.openLayer(2, placement);
    r.image(image, 0, 0, 4, 4, [0, 0, 1, 1], [1, 1, 1, 1]);
    r.closeLayer();
    r.closeLayer();
    r.end();
  };
  paint(0);
  const submitted = present(target.wire, 'wire');
  paint(1);
  paint(2);
  expect(submitted.commands[0]).toBe(DrawOp.LayerOpen);
  expect(submitted.commands[2]).toBe(0);
  expect(commands(present(target.wire, 'wire'), DrawOp.LayerReuse)).toHaveLength(1);
  expect(target.submissions).toBe(3);
  expectLayer(layers.layer(1), { x: 2, reused: true });
  expectLayer(layers.layer(2), { parent: 1, reused: true });
  images.release(first);
  paint(3);
  expect(commands(present(target.wire, 'wire'), DrawOp.LayerReuse)).toHaveLength(1);
  expectLayer(layers.layer(2), { parent: 1, reused: true });
  const presented = present(layers.frame, 'frame');
  expect(target.pictures.size).toBe(1);
  const resolved = commands(presented, DrawOp.Image).map((record) => presented.resources[nth(record, 13)]);
  expect(resolved[0]).toBe(other);
  expect(resolved[1]).toBe(image);
  expect(layers.frame).toBe(presented);
  r.begin(100, 60, 4);
  r.end();
  expect(present(layers.frame, 'frame').resources).toHaveLength(0);
  expect(layers.layer(1)).toBeUndefined();
});

test('a rejected submission cannot become the next reuse base or poison another surface', ({ onTestFinished }) => {
  const a = captureDrawBridge(5, 2),
    b = captureDrawBridge(6, 2);
  onTestFinished(a.destroy);
  onTestFinished(b.destroy);
  const id = a.images.create(pixel, 1, 1);
  const stale = present(a.images.get(id, 1, 1), 'image');
  a.images.release(id);
  function submit(target: typeof a, invalid = false) {
    const r = capable(target.renderer, 'openLayer', 'closeLayer');
    r.begin(40, 40, 0);
    r.openLayer(1, placement);
    r.rect(0, 0, 20, 20, [1, 0, 0, 1]);
    r.closeLayer();
    if (invalid) r.image(stale, 0, 0, 4, 4, [0, 0, 1, 1], [1, 1, 1, 1]);
    r.end();
  }
  submit(a);
  submit(b);
  expect(() => submit(a, true)).toThrow(/Unregistered/);
  expect(a.layers.frame).toBeUndefined();
  expect(a.wire).toBeUndefined();
  expect(a.layers.layer(1)).toBeUndefined();
  submit(a);
  submit(b);
  expectLayer(a.layers.layer(1), { reused: false });
  expectLayer(b.layers.layer(1), { reused: true });
  expect(a.submissions).toBe(2);
});

for (const drawVersion of [undefined, 2]) {
  test(`a retained portable root wakes after pixel release on protocol ${drawVersion ?? 1}`, async ({
    onTestFinished,
  }) => {
    const target = captureDrawBridge(7, drawVersion);
    const { images, renderer } = target;
    const clock = new ManualClock();
    const host = createHeadlessHost({ width: 90, height: 60, scale: 2 }, { clock });
    const ui = createPortableUI({
      renderer,
      images,
      host,
      retainFrame: true,
      layout: new FixedLayout(),
      fonts: new FontBook(),
    });
    onTestFinished(() => {
      ui.destroy();
      target.destroy();
    });
    const src = images.create(pixel, 1, 1);
    const ref = createRef<NodeHandle>();
    ui.render(<Image ref={ref} src={src} style={{ width: 12, height: 14 }} />);
    await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 5 });
    ui.frame();
    expect(target.wire).toMatchObject({ version: drawVersion ?? 1, width: 180, height: 120, time: 0 });
    expect([...nth(commands(present(target.wire, 'wire'), DrawOp.Image), 0).slice(3, 5)]).toEqual([24, 28]);
    const previous = target.layers.frame;
    clock.advance(15);
    ui.frame();
    expect(target.submissions).toBe(1);
    images.release(src);
    expect(target.layers.frame).toBe(previous);
    ui.frame();
    expect(target.submissions).toBe(2);
    expect(present(target.wire, 'wire').time).toBeCloseTo(0.015);
    expect(commands(present(target.layers.frame, 'frame'), DrawOp.Image)).toHaveLength(0);
    expect(target.pictures.size).toBe(0);
  });
}
