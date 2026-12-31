import { createRef, type ReactNode } from 'react';
import { test, expect, vi } from 'vitest';
import {
  animate,
  createHeadlessHost,
  createPortableUI,
  createScrollHandle,
  createTimeline,
  DrawOp,
  FontBook,
  ManualClock,
  RecordingRenderer,
  RetainedLayerDecoder,
  View,
  type NodeHandle,
} from '../src/core.ts';
import { FixedLayout } from './support/fixed-layout.ts';
import { commands } from './support/motion-harness.ts';
import { present } from '../src/present.ts';

function fixture(hosted = false, retainFrame = false) {
  const host = createHeadlessHost({ width: 200, height: 200, scale: 2 }, { clock: new ManualClock() });
  if (hosted) host.presentedTransforms = () => undefined;
  const renderer = new RecordingRenderer({ version: 2, timelines: true });
  const ui = createPortableUI({ host, renderer, layout: new FixedLayout(), fonts: new FontBook(), retainFrame });
  const viewport = createRef<NodeHandle>();
  const scroll = createScrollHandle();
  const decoder = new RetainedLayerDecoder();
  let frame = renderer.frame;
  function paint() {
    ui.frame();
    frame = decoder.decode(renderer.frame);
  }
  return {
    ui,
    paint,
    host,
    scroll,
    async mount(children: ReactNode, scrolling = false) {
      ui.render(
        <View
          ref={viewport}
          scrollHandle={scrolling ? scroll : undefined}
          style={{ width: 100, height: 50, overflow: scrolling ? 'scroll' : 'hidden' }}
        >
          {children}
        </View>,
      );
      await vi.waitFor(() => expect(viewport.current).not.toBeNull(), { interval: 2 });
      paint();
    },
    layers: () => commands(frame, DrawOp.LayerOpen).map((record) => record[1]),
    rects: () => commands(frame, DrawOp.Rect),
    frame: () => renderer.frame,
  };
}

const row = { position: 'absolute', width: 100, height: 20 } as const;

test('retains only explicit layers needed to place visible overflow', async ({ onTestFinished }) => {
  const f = fixture();
  onTestFinished(f.ui.destroy);
  const first = createRef<NodeHandle>();
  const empty = createRef<NodeHandle>();
  await f.mount(
    <>
      {[60, 120].map((top) => (
        <View key={top} layer ref={top === 60 ? first : undefined} style={{ ...row, top, background: '#ffffff' }}>
          <View onPress={() => {}} style={{ ...row, top: -20, background: '#ff0000' }}>
            <View style={{ width: 10, height: 10, background: '#00ff00' }} />
          </View>
        </View>
      ))}
      <View layer ref={empty} style={{ ...row, top: 10 }} />
    </>,
  );
  expect(f.layers()).toEqual([present(first.current, 'mounted node').id, present(empty.current, 'mounted node').id]);
  expect(f.rects().map((r) => [...r.slice(5, 8)])).toEqual([
    [1, 0, 0],
    [0, 1, 0],
  ]);
  expect(f.ui.isPointerOverUI({ x: 5, y: 45 })).toBe(true);
  expect(f.ui.isPointerOverUI({ x: 5, y: 55 })).toBe(false);
  expect(f.ui.isPointerOverUI({ x: 5, y: 105 })).toBe(false);
});

test('clipped controls remain focusable and their layers return after scroll', async ({ onTestFinished }) => {
  const f = fixture();
  onTestFinished(f.ui.destroy);
  const button = createRef<NodeHandle>();
  await f.mount(
    <View
      layer
      ref={button}
      focusable
      id="target"
      label="Target"
      onPress={() => {}}
      style={{ ...row, top: 100, background: '#ff0000' }}
    />,
    true,
  );
  expect(f.layers()).toEqual([]);
  expect(f.ui.isPointerOverUI({ x: 5, y: 105 })).toBe(false);
  expect(f.host.semantics).toMatchObject([{ label: 'Target', y: 100, clip: { h: 50 } }]);
  expect(f.ui.focus('target')).toBe(true);
  f.paint();
  expect(f.scroll.getSnapshot().offset).toBeGreaterThan(0);
  expect(f.layers()).toEqual([present(button.current, 'mounted node').id]);
  expect(f.host.semantics.some((n) => n.label === 'Target' && !n.hidden)).toBe(true);
  expect(f.ui.isPointerOverUI({ x: 5, y: 45 })).toBe(true);
});

test('keeps transformed and independently hosted children of a clipped placement', async ({ onTestFinished }) => {
  const f = fixture(true);
  onTestFinished(f.ui.destroy);
  const moving = createRef<NodeHandle>();
  const parent = createRef<NodeHandle>();
  const turned = createRef<NodeHandle>();
  await f.mount(
    <View layer ref={parent} style={{ ...row, top: 60 }}>
      <View ref={turned} style={{ ...row, rotate: Math.PI / 2, background: '#ff0000' }} />
      <View ref={moving} style={{ ...row, background: '#00ff00' }} />
    </View>,
  );
  expect(f.layers()).toEqual([present(parent.current, 'mounted node').id, present(turned.current, 'mounted node').id]);
  const motion = createTimeline(
    animate(moving, { translateY: [0, -40] }, { type: 'timing', duration: 100, curve: 'linear' }),
  );
  motion.play();
  f.paint();
  expect(f.frame().timelines?.map((t) => t.type)).toEqual(['create', 'play']);
  expect(f.layers()).toEqual([
    present(parent.current, 'mounted node').id,
    present(turned.current, 'mounted node').id,
    present(moving.current, 'mounted node').id,
  ]);
  expect(f.rects()).toHaveLength(2);
});

test('nested scissors alone never keep an invisible display list alive', async ({ onTestFinished }) => {
  const f = fixture();
  onTestFinished(f.ui.destroy);
  const visible = createRef<NodeHandle>();
  await f.mount(
    <>
      <View layer style={{ ...row, top: 100, overflow: 'hidden' }}>
        <View style={{ ...row, overflow: 'hidden', background: '#00ff00' }}>
          <View style={{ ...row, background: '#ff0000' }} />
        </View>
      </View>
      <View layer ref={visible} style={{ ...row, top: 10, background: '#0000ff' }} />
    </>,
  );
  expect(f.layers()).toEqual([present(visible.current, 'mounted node').id]);
  expect(f.rects()).toHaveLength(1);
  f.paint();
  expect(f.layers()).toEqual([present(visible.current, 'mounted node').id]);
  expect(f.rects()).toHaveLength(1);
});

test('attaching independent host placement invalidates clipped recordings', async ({ onTestFinished }) => {
  const f = fixture(false, true);
  onTestFinished(f.ui.destroy);
  const panel = createRef<NodeHandle>();
  await f.mount(<View layer ref={panel} onPress={() => {}} style={{ ...row, top: 100, background: '#ff0000' }} />);
  expect(f.layers()).toEqual([]);
  const id = present(panel.current, 'mounted node').id;
  f.host.presentedTransforms = () => ({ [id]: [1, 0, 0, 1, 0, 10] });
  f.paint();
  expect(f.layers()).toEqual([id]);
  expect(f.rects()).toHaveLength(1);
  expect(f.ui.isPointerOverUI({ x: 5, y: 15 })).toBe(true);
  delete f.host.presentedTransforms;
  f.paint();
  expect(f.layers()).toEqual([]);
  expect(f.ui.isPointerOverUI({ x: 5, y: 15 })).toBe(false);
});

test('nested placements retain the tighter local clip but rotated groups keep their content', async ({
  onTestFinished,
}) => {
  const f = fixture();
  onTestFinished(f.ui.destroy);
  const mask = createRef<NodeHandle>();
  const rotated = createRef<NodeHandle>();
  await f.mount(
    <>
      <View layer ref={mask} style={{ ...row, overflow: 'hidden' }}>
        <View layer style={{ ...row, top: 30, background: '#ff0000' }} />
      </View>
      <View layer ref={rotated} style={{ ...row, top: 60, rotate: Math.PI / 2, background: '#00ff00' }} />
    </>,
  );
  expect(f.layers()).toEqual([present(mask.current, 'mounted node').id, present(rotated.current, 'mounted node').id]);
  expect(f.rects()).toHaveLength(1);
});
