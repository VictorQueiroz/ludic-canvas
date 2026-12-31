import { createRef, useState, useLayoutEffect } from 'react';
import { expect, test, vi } from 'vitest';
import {
  CommandRenderer,
  createHeadlessHost,
  createPortableUI,
  FontBook,
  LayerTimelinePlayer,
  LayerValuePlayer,
  ManualClock,
  TextInput,
  View,
  withAnimation,
  useAnimatedValue,
  type DrawFrame,
  type NodeHandle,
  type ViewProps,
  type PortableUIOptions,
} from '../../src/core.ts';
import { FixedLayout } from '../support/fixed-layout.ts';
import { LayerSnapshots, expectLayer } from '../support/layer-snapshots.ts';
import { present } from '../../src/present.ts';
import { last, nth } from '../support/narrow.ts';

const linear = { type: 'timing', duration: 100, curve: 'linear' } as const;
const style = { width: 40, height: 20, background: '#ff0000' };
async function fixture(
  initial: ViewProps,
  options: {
    motion?: boolean;
    geometry?: boolean;
    reducedMotion?: boolean;
    presentation?: PortableUIOptions['presentation'];
    bound?: boolean;
    exitingParent?: boolean;
  } = {},
) {
  const clock = new ManualClock();
  const host = createHeadlessHost({ width: 200, height: 160, scale: 2 }, { clock });
  if (options.geometry !== false) host.presentedTransforms = () => undefined;
  const values = new LayerValuePlayer();
  host.presentedValues = () => values.snapshot();
  const player = new LayerTimelinePlayer(values);
  const frames: DrawFrame[] = [];
  let reject = false;
  const renderer = new CommandRenderer(
    (frame) => {
      if (reject) throw new Error('Rejected frame');
      player.submit(frame);
      frames.push({ ...frame, commands: frame.commands.slice() });
    },
    { version: 2, motion: options.motion !== false, values: (commands) => values.apply(commands, clock.now()) },
  );
  const ui = createPortableUI({
    host,
    renderer,
    layout: new FixedLayout(),
    fonts: new FontBook(),
    retainFrame: true,
    reducedMotion: options.reducedMotion,
    presentation: options.presentation,
  });
  const card = createRef<NodeHandle>();
  let committed: ViewProps | undefined;
  let update!: (props: ViewProps) => void;
  function Card() {
    const [props, set] = useState(initial);
    const value = useAnimatedValue(10);
    update = set;
    useLayoutEffect(() => {
      committed = props;
    }, [props]);
    return (
      <View
        {...props}
        ref={card}
        style={{ ...style, ...props.style, ...(options.bound ? { translateX: value } : {}) }}
      />
    );
  }
  ui.render(
    options.exitingParent ? (
      <View exit={{ opacity: 0, animation: linear }}>
        <Card />
      </View>
    ) : (
      <Card />
    ),
  );
  await vi.waitFor(() => expect(card.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  const layers = new LayerSnapshots();
  return {
    ui,
    async render(props: ViewProps) {
      update(props);
      await vi.waitFor(() => expect(committed).toBe(props), { interval: 2 });
    },
    frames,
    host,
    card,
    player,
    change(props: ViewProps, transaction: Parameters<typeof withAnimation>[0] = 0) {
      withAnimation(transaction, () => update(props));
    },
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
      layers.read(present(player.sample(time), 'sampled frame'));
      return layers.layer(card);
    },
    report() {
      for (const event of player.takeAnimationEvents()) present(ui.animationEvent, 'animationEvent')(event);
    },
  };
}

test('one transaction records only changed model properties and leaves painting idle', async ({ onTestFinished }) => {
  const f = await fixture({ transition: linear });
  onTestFinished(f.ui.destroy);
  expect(nth(f.frames, 0).animations).toBeUndefined();
  const next = { transition: linear, style: { opacity: 0.25, translateX: 30 } };
  f.change(next);
  const frame = f.frame(0);
  expect(frame.animations).toMatchObject([
    { property: 'opacity', from: 1, target: 0.25, spec: linear },
    { property: 'translateX', from: 0, target: 60, spec: linear },
  ]);
  expect(frame.commands[8]).toBe(0.25);
  expect(frame.commands[9]).toBe(60);
  expectLayer(f.present(50), { opacity: 0.625, translateX: 30 });
  expect(f.frame(50)).toBe(frame);
  f.change({ ...next, label: 'Updated' });
  expect(f.frame(60).animations).toBeUndefined();
  expectLayer(f.present(75), { opacity: 0.4375, translateX: 45 });
});

test('retains a fading layer until its own terminal event and ignores unrelated/stale reports', async ({
  onTestFinished,
}) => {
  const f = await fixture({ transition: linear });
  onTestFinished(f.ui.destroy);
  f.change({ transition: linear, style: { opacity: 0 } });
  const start = f.frame(0);
  const change = nth(present(start.animations, 'animations'), 0);
  expectLayer(f.present(50), { opacity: 0.5 });
  f.report();
  present(
    f.ui.animationEvent,
    'animationEvent',
  )({
    layer: change.layer,
    id: present(change.id, 'id') + 1,
    property: 'opacity',
    phase: 'completed',
    value: 0,
    velocity: 0,
  });
  expect(f.frame(90)).toBe(start);
  f.present(100);
  f.report();
  expect(f.frame(100)).not.toBe(start);
  expect(f.present(100)).toBeUndefined();
});

test('uses explicit per-property precedence and preserves an uncommitted transaction on retry', async ({
  onTestFinished,
}) => {
  const f = await fixture({});
  onTestFinished(f.ui.destroy);
  f.change({ transition: { opacity: 0 }, style: { opacity: 0.5, translateX: 20 } }, 100);
  f.reject(true);
  expect(() => f.frame(0)).toThrow('Rejected frame');
  f.reject(false);
  const changes = present(f.frame(20).animations, 'animations');
  expect(changes.find((c) => c.property === 'opacity')?.spec).toBeUndefined();
  expect(changes.find((c) => c.property === 'translateX')).toMatchObject({
    from: 0,
    target: 40,
    spec: { duration: 100 },
  });
  expect(f.frame(30)).toBe(f.frames[1]);
});

test('binds a scalar and only commits the remaining components', async ({ onTestFinished }) => {
  const f = await fixture({ transition: linear }, { bound: true });
  onTestFinished(f.ui.destroy);
  f.change({ transition: linear, style: { rotate: 1, scaleX: 2, scaleY: 3, opacity: 0.4 } });
  const frame = f.frame(0);
  expect(frame.bindings?.map((b) => 'channel' in b && b.channel)).toEqual(['translateX']);
  expect(frame.animations?.map((c) => c.property).sort()).toEqual(['opacity', 'rotation', 'scaleX', 'scaleY']);
  expectLayer(f.present(50), { translateX: 20, rotation: 0.5, scaleX: 1.5, scaleY: 2, opacity: 0.7 });
});

test('preserves the background model and disappearing fill for host-side patches', async ({ onTestFinished }) => {
  const f = await fixture({ transition: linear, fill: 1, style: { borderRadius: 2, borderColor: '#ffffff' } });
  onTestFinished(f.ui.destroy);
  f.change({ transition: linear, fill: 0, style: { borderRadius: 6, borderColor: '#000000', background: '#0000ff' } });
  const frame = f.frame(0);
  expect(frame.animations?.map((c) => c.property).sort()).toEqual([
    'background',
    'borderColor',
    'cornerRadius',
    'fill',
  ]);
  expectLayer(f.present(50), { color: [0.5, 0, 0.5, 1] });
  const commands = present(f.player.sample(50), 'sampled frame').commands;
  expect(commands[24 + 9]).toBe(8);
  expect(commands[48 + 3]).toBe(40);
  expect(commands[72 + 5]).toBe(0.5);
});

test.for([{ motion: false }, { geometry: false }])(
  'without full negotiation %j leaves transitions on the root clock',
  async (options, { onTestFinished }) => {
    const f = await fixture({ transition: linear }, options);
    onTestFinished(f.ui.destroy);
    f.change({ transition: linear, style: { opacity: 0.25 } });
    const frame = f.frame(0);
    expect(frame.animations).toBeUndefined();
    expect(f.frame(50)).not.toBe(frame);
    expectLayer(f.present(50), { opacity: 0.625 });
  },
);

test('entry effects remain with the presence clock even on a capable host', async ({ onTestFinished }) => {
  const enter = { translateY: 8, opacity: 0, duration: 100 };
  const f = await fixture({ enter });
  onTestFinished(f.ui.destroy);
  expect(nth(f.frames, 0).animations).toBeUndefined();
  f.change({ enter, label: 'new label' });
  expect(f.frame(40).animations).toBeUndefined();
  const mid = present(f.present(40), 'present()').opacity;
  expect(mid).toBeGreaterThan(0);
  expect(mid).toBeLessThan(1);
  f.frame(100);
  expectLayer(f.present(100), { opacity: 1 });
});

test('reduced motion honors explicit keep without animating unrequested spatial changes', async ({
  onTestFinished,
}) => {
  const transition = { opacity: { ...linear, reducedMotion: 'keep' as const }, translateX: linear };
  const f = await fixture({ transition }, { reducedMotion: true });
  onTestFinished(f.ui.destroy);
  f.change({ transition, style: { opacity: 0.5, translateX: 15 } });
  const frame = f.frame(0);
  expect(frame.animations?.find((c) => c.property === 'opacity')?.spec).toEqual(transition.opacity);
  expect(frame.animations?.find((c) => c.property === 'translateX')?.spec).toBeUndefined();
  expectLayer(f.present(50), { opacity: 0.75, translateX: 30 });
});

test('separate scroll presentation keeps measurement and painting on the local clock', async ({ onTestFinished }) => {
  const prepare: NonNullable<PortableUIOptions['presentation']>['prepare'] = (root, _nodes, painter, frame) => {
    painter.measure(root, frame);
    return true;
  };
  const f = await fixture(
    {},
    {
      presentation: {
        active: new Set(),
        info: { regions: 0, tiles: 0, rasterBytes: 0, copiedTiles: 0, copyCallMs: 0, drawCalls: 0, submittedQuads: 0 },
        prepare,
        capture() {},
        afterPaint() {},
        setEnabled() {},
        destroy() {},
      },
    },
  );
  onTestFinished(f.ui.destroy);
  f.change({ style: { translateX: 20 } }, 100);
  expect(f.frame(0).animations).toBeUndefined();
  const mid = f.frame(50);
  expect(mid.commands[2]).toBeGreaterThan(0);
  expect(mid.commands[2]).toBeLessThan(40);
});

test('a transaction releasing to an ordinary retained model never pins a stale endpoint', async ({
  onTestFinished,
}) => {
  const f = await fixture({ layer: true, transition: linear });
  onTestFinished(f.ui.destroy);
  f.change({ layer: true, transition: linear, style: { translateX: 40 } });
  f.frame(0);
  f.present(100);
  f.report();
  await f.render({ layer: true, style: { translateX: 15 } });
  f.frame(110);
  const layer = present(f.present(110), 'present()');
  expect(layer.x + layer.translateX).toBe(30);
});

test('a stale completion cannot release a replacement during a reversal', async ({ onTestFinished }) => {
  const f = await fixture({ transition: linear });
  onTestFinished(f.ui.destroy);
  f.change({ transition: linear, style: { opacity: 0.5 } });
  f.frame(0);
  f.change({ transition: linear, style: { opacity: 0 } });
  const next = f.frame(50);
  f.report();
  expectLayer(f.present(100), { opacity: 0.375 });
  expect(f.frame(100)).toBe(next);
  f.present(150);
  f.report();
  f.frame(150);
  expect(f.present(150)).toBeUndefined();
});

test('the local fallback retains a non-model autoreverse endpoint', async ({ onTestFinished }) => {
  const transition = { ...linear, repeat: 1, autoreverse: true };
  const f = await fixture({ transition });
  onTestFinished(f.ui.destroy);
  f.change({ transition, style: { opacity: 0.25 } });
  expect(f.frame(0).animations).toBeUndefined();
  f.frame(200);
  expectLayer(f.present(200), { opacity: 1 });
});

test('keeps independently treated surfaces on the local clock', async ({ onTestFinished }) => {
  const corners = { topLeft: { shape: 'scoop', radius: 4 } } as const;
  const f = await fixture({ transition: linear, style: { corners } });
  onTestFinished(f.ui.destroy);
  f.change({ transition: linear, style: { corners, background: '#0000ff' } });
  const start = f.frame(0);
  expect(start.animations).toBeUndefined();
  const mid = f.frame(50);
  expect(mid.commands).not.toEqual(start.commands);
  expect(f.frame(100).commands).not.toEqual(mid.commands);
});

test('an unsupported treatment keeps the whole style change local', async ({ onTestFinished }) => {
  const transition = { translateX: linear, opacity: linear, background: linear };
  const corners = { topLeft: { shape: 'scoop', radius: 4 } } as const;
  const f = await fixture({ transition, style: { corners } });
  const reference = await fixture({ transition, style: { corners } }, { motion: false });
  for (const root of [f, reference]) {
    onTestFinished(root.ui.destroy);
    root.change({ transition, style: { corners, translateX: 20, opacity: 0.5, background: '#0000ff' } });
  }
  for (const t of [0, 50, 100]) {
    const frame = f.frame(t);
    expect(frame.animations).toBeUndefined();
    expect(frame.commands).toEqual(reference.frame(t).commands);
  }
});

test.each([
  [{ scale: 2 }, { scaleX: 3 }, linear],
  [{ scaleX: 3 }, { scale: 2 }, linear],
  [{ scale: 1 }, { scale: -1 }, linear],
  [{ scale: 1 }, { scale: 0 }, { type: 'spring', response: 500, dampingFraction: 0.2 } as const],
] as const)('keeps incompatible scale changes local: %o to %o', async (before, after, transition) => {
  const f = await fixture({ transition, style: before });
  try {
    f.change({ transition, style: after });
    expect(f.frame(0).animations).toBeUndefined();
  } finally {
    f.ui.destroy();
  }
});

test.each([0.2, 1])('hands a hosted fade to local interaction styling with target %s', async (opacity) => {
  const f = await fixture({ transition: linear });
  try {
    f.change({ transition: linear, style: { opacity: 0.2 } });
    f.frame(0);
    expectLayer(f.present(50), { opacity: 0.6 });
    f.change({ transition: linear, style: { opacity }, hoverStyle: { opacity: 1 } });
    const local = f.frame(50);
    expect(local.commands[8]).toBeCloseTo(0.6);
    expect(f.frame(75).commands[8]).toBeCloseTo(opacity === 1 ? 0.7 : 0.4);
  } finally {
    f.ui.destroy();
  }
});

test('a rejected local takeover preserves the pending retarget policy', async ({ onTestFinished }) => {
  const f = await fixture({});
  onTestFinished(f.ui.destroy);
  f.change({ style: { opacity: 0.2 } }, linear);
  f.frame(0);
  expectLayer(f.present(50), { opacity: 0.6 });
  f.change({ style: { opacity: 1 }, hoverStyle: { opacity: 0.8 } }, linear);
  f.reject(true);
  expect(() => f.frame(50)).toThrow('Rejected frame');
  f.reject(false);
  expect(f.frame(60).commands[8]).toBeCloseTo(0.52);
  expect(f.frame(110).commands[8]).toBeCloseTo(0.76);
});

test('an unrelated commit preserves the accepted reduced-motion keep policy', async ({ onTestFinished }) => {
  const f = await fixture({}, { reducedMotion: true });
  onTestFinished(f.ui.destroy);
  const style = { opacity: 0.2 };
  f.change({ style }, { ...linear, reducedMotion: 'keep' });
  f.frame(0);
  expectLayer(f.present(50), { opacity: 0.6 });
  f.change({ style, label: 'Updated' });
  expect(f.frame(50).animations).toBeUndefined();
  expectLayer(f.present(75), { opacity: 0.4 });
});

test('a nested platform editor inherits the parent fade on the local clock', async ({ onTestFinished }) => {
  const children = (
    <View>
      <TextInput id="editor" label="Edit" value="text" onValueChange={() => {}} />
    </View>
  );
  const f = await fixture({ transition: linear, children });
  onTestFinished(f.ui.destroy);
  const opacity = () => f.host.semantics.find((node) => node.id === 'editor')?.opacity;
  expect(opacity()).toBe(1);
  f.change({ transition: linear, children, style: { opacity: 0.2 } });
  f.frame(0);
  f.frame(50);
  expect(opacity()).toBeCloseTo(0.6);
  f.frame(100);
  expect(opacity()).toBeCloseTo(0.2);
});

test('mounting an editor mid-fade restores the accepted clock for its ancestor', async ({ onTestFinished }) => {
  const f = await fixture({ transition: linear, children: <View /> });
  onTestFinished(f.ui.destroy);
  const next = { transition: linear, style: { opacity: 0.2 } };
  f.change({ ...next, children: <View /> });
  expect(f.frame(0).animations?.[0]?.property).toBe('opacity');
  f.change({
    ...next,
    children: (
      <View>
        <TextInput id="editor" label="Edit" value="text" onValueChange={() => {}} />
      </View>
    ),
  });
  f.frame(50);
  expect(f.host.semantics.find((node) => node.id === 'editor')?.opacity).toBeCloseTo(0.6);
});

test('an exit-bearing ancestor keeps descendant styles on the local clock', async ({ onTestFinished }) => {
  const f = await fixture({ transition: linear }, { exitingParent: true });
  onTestFinished(f.ui.destroy);
  f.change({ transition: linear, style: { opacity: 0.2 } });
  expect(f.frame(0).animations).toBeUndefined();
  const mid = f.frame(50);
  expect(mid.commands[8]).toBeCloseTo(0.6);
  f.ui.render(null);
  await vi.waitFor(() => expect(f.card.current).toBeNull(), { interval: 2 });
  expect(f.frame(50).commands[8]).toBeCloseTo(0.6);
});

test('additive scale retargets keep carried velocity on the clamped painter', async ({ onTestFinished }) => {
  const f = await fixture({ transition: linear, style: { scale: 2 } });
  onTestFinished(f.ui.destroy);
  f.change({ transition: linear, style: { scale: 1 } });
  f.frame(0);
  expectLayer(f.present(90), { scaleX: 1.1 });
  f.change({ transition: { ...linear, duration: 1000, additive: true }, style: { scale: 0.1 } });
  expect(f.frame(90).animations?.every((change) => !change.spec)).toBe(true);
});

test('repeating length springs stay on the logical-unit clock at DPR 2', async ({ onTestFinished }) => {
  const transition = { type: 'spring', response: 500, dampingFraction: 0.4, repeat: 'forever' } as const;
  const f = await fixture({ transition });
  const reference = await fixture({ transition }, { motion: false });
  for (const root of [f, reference]) {
    onTestFinished(root.ui.destroy);
    root.change({ transition, style: { translateX: 100 } });
  }
  for (const t of [0, 2500]) {
    const frame = f.frame(t);
    expect(frame.animations).toBeUndefined();
    expect(frame.commands).toEqual(reference.frame(t).commands);
  }
});

test('a temporarily hidden view resumes the interrupted clock on reveal', async ({ onTestFinished }) => {
  const f = await fixture({ transition: linear });
  onTestFinished(f.ui.destroy);
  const props = { transition: linear, style: { opacity: 0.2 } };
  f.change(props);
  f.frame(0);
  expectLayer(f.present(50), { opacity: 0.6 });
  f.change({ ...props, style: { ...props.style, display: 'none' } });
  f.frame(50);
  f.report();
  f.change(props);
  expect(f.frame(60).commands[8]).toBeCloseTo(0.52);
  expect(f.frame(100).commands[8]).toBeCloseTo(0.2);
});
