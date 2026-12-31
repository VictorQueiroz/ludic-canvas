import { layerTransform, type LayerTransform } from '../../src/platform/layer-geometry.ts';
import { createRef } from 'react';
import { expect, test, vi } from 'vitest';
import {
  animate,
  createHeadlessHost,
  createPortableUI,
  createTimeline,
  CommandRenderer,
  FontBook,
  LayerTimelinePlayer,
  ManualClock,
  parallel,
  View,
  type DrawFrame,
  type NodeHandle,
} from '../../src/core.ts';
import { FixedLayout } from '../support/fixed-layout.ts';
import { expectLayer, LayerSnapshots } from '../support/layer-snapshots.ts';
import { present } from '../../src/present.ts';
import { last, nth } from '../support/narrow.ts';

const linear = { type: 'timing', duration: 100, curve: 'linear' } as const;
const style = { width: 60, height: 40, background: '#ff0000' };
async function fixture({ transforms = true, timelines = true, hidden = false, interaction = '' } = {}) {
  const clock = new ManualClock();
  const host = createHeadlessHost({ width: 240, height: 160, scale: 2 }, { clock });
  const layers = new LayerSnapshots();
  let presented: Record<number, LayerTransform> | undefined;
  if (transforms) host.presentedTransforms = () => presented;
  const player = new LayerTimelinePlayer();
  const frames: DrawFrame[] = [];
  let reject = false;
  const blends = interaction === 'color' || interaction === 'opacity';
  const renderer = new CommandRenderer(
    (frame) => {
      if (reject) throw new Error('not accepted');
      player.submit(frame);
      frames.push({ ...frame, commands: frame.commands.slice() });
    },
    { version: 2, timelines, motion: blends, blends },
  );
  const ui = createPortableUI({ host, layout: new FixedLayout(), renderer, fonts: new FontBook(), retainFrame: true });
  const parent = createRef<NodeHandle>(),
    child = createRef<NodeHandle>();
  ui.render(
    <View ref={parent} style={{ ...style, opacity: hidden ? 0 : 1, translateX: 4 }}>
      <View
        ref={child}
        style={style}
        hoverStyle={
          interaction === 'hover'
            ? { scaleX: 0.5 }
            : interaction === 'color'
              ? { background: '#ffffff' }
              : interaction === 'opacity'
                ? { opacity: 0.5 }
                : undefined
        }
        pressStyle={interaction === 'press' ? { scaleY: 0.5 } : undefined}
        label="Target"
        onPress={() => {}}
      />
    </View>,
  );
  await vi.waitFor(() => expect(child.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  return {
    host,
    ui,
    player,
    frames,
    parent,
    child,
    layers,
    reject(value: boolean) {
      reject = value;
    },
    frame(time: number) {
      clock.set(time);
      ui.frame();
      return last(frames);
    },
    present(time: number) {
      clock.set(time);
      const list = layers.read(present(player.sample(time), 'sampled frame'));
      presented = {};
      for (const layer of list.values()) {
        if (layer.opacity <= 0.003 || (layer.parent !== undefined && !presented[layer.parent])) continue;
        presented[layer.id] = layerTransform(
          layer,
          host.size().scale,
          layer.parent === undefined ? undefined : presented[layer.parent],
        );
      }
    },
    report() {
      for (const e of player.takeEvents()) present(ui.timelineEvent, 'timelineEvent')(e);
    },
  };
}

test('one transaction starts a nested timeline; the host refreshes without another root paint', async ({
  onTestFinished,
}) => {
  const f = await fixture({ hidden: true });
  onTestFinished(f.ui.destroy);
  const action = createTimeline(
    parallel([
      animate(f.parent, { opacity: [0, 1], translateX: [2, 12] }, linear),
      animate(f.child, { scale: [1, 2], background: '#0000ff' }, linear),
    ]),
  );
  action.play();
  const frame = f.frame(0);
  expect(frame.timelines?.map((c) => c.type)).toEqual(['create', 'play']);
  expect(JSON.stringify(frame.timelines)).toContain('"units":{"length":2,"alpha":1}');
  f.present(50);
  expectLayer(f.layers.layer(f.parent), { opacity: 0.5, x: 0, translateX: 14 });
  expectLayer(f.layers.layer(f.child), {
    parent: present(f.parent.current, 'mounted node').id,
    scaleX: 1.5,
    scaleY: 1.5,
    color: [0.5, 0, 0.5, 1],
  });
  expect(f.frame(99)).toBe(frame);
  f.present(100);
  f.report();
  expect(await action.finished).toBe(true);
  action.reverse();
  expect(f.frame(100).timelines?.map((c) => c.type)).toEqual(['reverse']);
  f.present(200);
  f.report();
  expect(await action.finished).toBe(true);
});

test('commands survive failed submissions; stale and duplicate reports cannot complete another play', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.ui.destroy);
  const action = createTimeline(animate(f.child, { translateX: [0, 20] }, linear));
  action.play();
  f.reject(true);
  expect(() => f.frame(0)).toThrow('not accepted');
  f.reject(false);
  const sent = present(f.frame(20).timelines, 'timelines');
  expect(sent.map((c) => c.type)).toEqual(['create', 'play']);
  f.present(120);
  const stale = nth(f.player.takeEvents(), 0);
  action.reverse();
  present(f.ui.timelineEvent, 'timelineEvent')(stale);
  const done = vi.fn();
  const notified = action.finished.then(done);
  f.frame(120);
  await Promise.resolve();
  expect(done).not.toHaveBeenCalled();
  f.present(220);
  const current = nth(f.player.takeEvents(), 0);
  present(f.ui.timelineEvent, 'timelineEvent')(current);
  present(f.ui.timelineEvent, 'timelineEvent')(current);
  expect(await action.finished).toBe(true);
  expect(done).toHaveBeenCalledTimes(1);
  await notified;
});

test('removing a target withdraws the whole timeline and stale replies are harmless', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.ui.destroy);
  const action = createTimeline(animate(f.parent, { translateX: 15 }, linear));
  action.play();
  f.frame(0);
  f.ui.render(null);
  await vi.waitFor(() => expect(f.parent.current).toBeNull(), { interval: 2 });
  expect(await action.finished).toBe(false);
  expect(f.frame(10).timelines?.map((c) => c.type)).toEqual(['cancel']);
  expect(f.player.running()).toBe(false);
  f.ui.destroy();
  f.report();
});

test.for([{ transforms: false }, { timelines: false }])(
  'keeps local sampling when a capability is missing: %j',
  async (options, { onTestFinished }) => {
    const f = await fixture(options);
    onTestFinished(f.ui.destroy);
    const action = createTimeline(animate(f.parent, { translateX: [0, 10] }, linear));
    action.play();
    expect(f.frame(0).timelines).toBeUndefined();
    expect(f.frame(50).timelines).toBeUndefined();
    f.present(50);
    expectLayer(f.layers.layer(f.parent), { x: 10, translateX: 0 });
    f.frame(100);
    expect(await action.finished).toBe(true);
  },
);

test('a DPR change returns a running clock to local paint without restarting it', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.ui.destroy);
  const action = createTimeline(animate(f.parent, { translateX: [0, 10] }, linear));
  action.play();
  expect(f.frame(0).timelines?.map((c) => c.type)).toEqual(['create', 'play']);
  f.host.resize(240, 160, 3);
  expect(f.frame(50).timelines?.map((c) => c.type)).toEqual(['cancel']);
  f.present(50);
  expectLayer(f.layers.layer(f.parent), { x: 15 });
  f.report();
  f.frame(100);
  expect(await action.finished).toBe(true);
});

test('a fresh timeline starts from the in-flight presentation without an intervening root frame', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.ui.destroy);
  const first = createTimeline(animate(f.parent, { translateX: [0, 100] }, linear));
  first.play();
  f.frame(0);
  f.present(50);
  const replacement = createTimeline(animate(f.parent, { translateX: 80 }, linear));
  replacement.play();
  f.frame(50);
  f.present(100);
  expectLayer(f.layers.layer(f.parent), { translateX: 130 });
});

test('presented transforms drive hit testing on a retained host refresh', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.ui.destroy);
  const action = createTimeline(animate(f.parent, { translateX: [0, 180] }, linear));
  action.play();
  const frame = f.frame(0);
  f.present(50);
  expect(f.frame(50)).toBe(frame);
  expect(f.ui.isPointerOverUI({ x: 5, y: 5 })).toBe(false);
  expect(f.ui.isPointerOverUI({ x: 95, y: 5 })).toBe(true);
  expect(f.host.semantics.find((n) => n.label === 'Target')).toMatchObject({ x: 90 });
});

test('a host cancellation settles the handle and restores the ordinary model', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.ui.destroy);
  const action = createTimeline(animate(f.parent, { translateX: [0, 180] }, linear));
  action.play();
  const sent = nth(present(f.frame(0).timelines, 'timelines'), 1);
  present(
    f.ui.timelineEvent,
    'timelineEvent',
  )({ phase: 'cancelled', time: 1, timeline: sent.timeline, sequence: sent.sequence });
  expect(await action.finished).toBe(false);
  expect(f.frame(2).timelines?.map((c) => c.type)).toEqual(['cancel']);
  f.present(2);
  expect(f.layers.layer(f.parent)).toBeUndefined();
});

test('handoff preserves a terminal report still in transit after compiling an implicit start', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.ui.destroy);
  const first = createTimeline(animate(f.parent, { translateX: 20 }, linear));
  first.play();
  f.frame(0);
  f.present(100);
  const second = createTimeline(animate(f.parent, { translateX: 10 }, linear));
  second.play();
  f.frame(100);
  const done = vi.fn();
  const notified = first.finished.then(done);
  f.host.resize(200, 200, 3);
  f.frame(120);
  f.report();
  await Promise.resolve();
  await Promise.resolve();
  expect(done).toHaveBeenCalledWith(true);
  await notified;
});

test.for(['accepted', 'pending'])(
  'a terminal host report survives handoff when the pause is %s',
  async (pause, { onTestFinished }) => {
    const f = await fixture();
    onTestFinished(f.ui.destroy);
    const action = createTimeline(animate(f.parent, { translateX: [0, 20] }, linear));
    const done = vi.fn();
    const notified = action.finished.then(done);
    action.play();
    f.frame(0);
    f.present(100);
    const terminal = nth(f.player.takeEvents(), 0);
    expect(terminal.phase).toBe('finished');
    action.pause();
    if (pause === 'accepted') {
      expect(f.frame(100).timelines?.map((c) => c.type)).toEqual(['pause']);
      await Promise.resolve();
      expect(done).not.toHaveBeenCalled();
    }
    f.host.resize(240, 160, 3);
    expect(f.frame(120).timelines?.map((c) => c.type)).toEqual(['cancel']);
    present(f.ui.timelineEvent, 'timelineEvent')(terminal);
    f.present(120);
    expectLayer(f.layers.layer(f.parent), { x: 60 });
    await Promise.resolve();
    await Promise.resolve();
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
    await notified;
  },
);

test('a mid-run pause survives fallback without reporting completion or advancing the clock', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.ui.destroy);
  const action = createTimeline(animate(f.parent, { translateX: [0, 20] }, linear));
  const done = vi.fn();
  const notified = action.finished.then(done);
  action.play();
  f.frame(0);
  action.pause();
  f.frame(50);
  f.host.resize(240, 160, 3);
  f.frame(150);
  f.present(150);
  expectLayer(f.layers.layer(f.parent), { x: 30 });
  await Promise.resolve();
  await Promise.resolve();
  expect(done).not.toHaveBeenCalled();
  action.play();
  f.frame(160);
  f.frame(210);
  expect(await action.finished).toBe(true);
  await notified;
});

test('keeps a scale spring collapsed during negative overshoot instead of reflecting the layer', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.ui.destroy);
  const action = createTimeline(
    animate(
      f.child,
      { scale: [1, 0] },
      {
        type: 'spring',
        response: 400,
        dampingFraction: 0.4,
      },
    ),
  );
  action.play();
  f.frame(0);
  f.frame(200);
  f.present(200);
  expect(f.layers.layer(f.child)).toBeUndefined();
  expect(f.frames.every((frame) => !frame.timelines?.length)).toBe(true);
});

test.for(['hover', 'press'])(
  'multiplies the %s axis by the uniform timeline scale',
  async (interaction, { onTestFinished }) => {
    const f = await fixture({ interaction });
    onTestFinished(f.ui.destroy);
    f.ui.setReducedMotion(true);
    f.host.dispatch({
      type: interaction === 'hover' ? 'pointermove' : 'pointerdown',
      pointerId: 1,
      pointerType: 'mouse',
      x: 34,
      y: 20,
      button: 0,
      buttons: interaction === 'hover' ? 0 : 1,
      defaultPrevented: false,
      preventDefault() {},
      stopPropagation() {},
    });
    f.frame(0);
    f.ui.setReducedMotion(false);
    const action = createTimeline(animate(f.child, { scale: [1, 2] }, linear));
    action.play();
    f.frame(0);
    f.frame(50);
    f.present(50);
    expectLayer(f.layers.layer(f.child), {
      scaleX: interaction === 'hover' ? 0.75 : 1.5,
      scaleY: interaction === 'press' ? 0.75 : 1.5,
    });
  },
);

test('a delegated translation replaces only local motion, not the layout displacement', async ({ onTestFinished }) => {
  const f = await fixture();
  onTestFinished(f.ui.destroy);
  const old = present(f.parent.current, 'mounted node').id;
  const action = createTimeline(animate(f.parent, { translateX: [0, 20] }, linear));
  action.play();
  expect(f.frame(0).timelines?.map((c) => c.type)).toEqual(['create', 'play']);
  const moved = createRef<NodeHandle>();
  f.ui.render(<View ref={moved} move={linear} style={{ ...style, left: 40 }} />);
  await vi.waitFor(() => expect(moved.current?.id).toBe(old), { interval: 2 });
  f.frame(0);
  f.present(0);
  expectLayer(f.layers.layer(moved), { x: 0, translateX: 0 });
  f.frame(50);
  f.present(50);
  expectLayer(f.layers.layer(moved), { x: 40, translateX: 20 });
  f.frame(100);
  f.present(100);
  expectLayer(f.layers.layer(moved), { x: 80, translateX: 40 });
});

test('a host can present a color interaction alongside a timeline and report each independently', async ({
  onTestFinished,
}) => {
  const f = await fixture({ interaction: 'color' });
  onTestFinished(f.ui.destroy);
  f.host.dispatch({
    type: 'pointermove',
    pointerId: 1,
    pointerType: 'mouse',
    x: 34,
    y: 20,
    button: 0,
    buttons: 0,
    defaultPrevented: false,
    preventDefault() {},
    stopPropagation() {},
  });
  const action = createTimeline(animate(f.child, { translateX: [0, 20] }, linear));
  action.play();
  const model = f.frame(0);
  expect(model.timelines?.map((c) => c.type)).toEqual(['create', 'play']);
  f.present(50);
  const layer = f.layers.layer(f.child);
  expectLayer(layer, { translateX: 20 });
  expect(layer.color?.[1]).toBeCloseTo(0.5, 1);
  expect(f.frame(50)).toBe(model);
  f.present(600);
  f.report();
  expect(await action.finished).toBe(true);
  const events = f.player.takeAnimationEvents();
  expect(events.some((event) => event.phase === 'completed' && event.property === 'hover')).toBe(true);
  for (const event of events) present(f.ui.animationEvent, 'animationEvent')(event);
  f.frame(600);
  f.present(600);
  expectLayer(f.layers.layer(f.child), { color: [1, 1, 1, 1] });
});

test('leaves opacity to the timeline instead of handing off a second fade', async ({ onTestFinished }) => {
  const f = await fixture({ interaction: 'opacity' });
  onTestFinished(f.ui.destroy);
  f.host.dispatch({
    type: 'pointermove',
    pointerId: 1,
    pointerType: 'mouse',
    x: 34,
    y: 20,
    button: 0,
    buttons: 0,
    defaultPrevented: false,
    preventDefault() {},
    stopPropagation() {},
  });
  const action = createTimeline(animate(f.child, { opacity: [1, 0.2] }, linear));
  action.play();
  const model = f.frame(0);
  expect(model.timelines?.map((c) => c.type)).toEqual(['create', 'play']);
  expect(model.animations?.length ?? 0).toBe(0);
  f.present(50);
  expectLayer(f.layers.layer(f.child), { opacity: 0.6 });
});
