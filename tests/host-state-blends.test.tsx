import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import {
  DrawOp,
  TextInput,
  withAnimation,
  Text,
  Image,
  View,
  LayerTimelinePlayer,
  RecordingRenderer,
  type DrawFrame,
} from '../src/core.ts';
import { DRAW_COMMAND_STRIDE as stride } from '../src/platform/draw-ops.ts';
import { nativeCommands } from '../src/platform/native-commands.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { present } from '../src/present.ts';
import { capable, nth } from './support/narrow.ts';

function setup(beforeSubmit?: (frame: DrawFrame) => void) {
  const player = new LayerTimelinePlayer();
  const frames: DrawFrame[] = [];
  const renderer = new RecordingRenderer({ version: 2, motion: true, blends: true, decorations: true });
  const record = renderer.submit;
  vi.spyOn(renderer, 'submit').mockImplementation((frame) => {
    beforeSubmit?.(frame);
    player.submit(frame);
    record(frame);
    frames.push(renderer.frame);
  });
  const ui = createMotionHarness({
    retainFrame: true,
    renderer,
    images: {
      bytes: 4,
      revision: 0,
      get: (id) => ({ handle: id, width: 1, height: 1, bytes: 4 }),
      tick() {},
      invalidate() {},
      dispose() {},
      async preload() {},
    },
  });
  const pointer = (type: 'pointermove' | 'pointerdown' | 'pointerup', x: number) =>
    ui.host.dispatch({
      type,
      x,
      y: 15,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: type === 'pointerdown' ? 1 : 0,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    });
  const sample = (ms: number, op: (typeof DrawOp)[keyof typeof DrawOp] = DrawOp.Rect) =>
    commands(present(player.sample(ms), 'sampled frame'), op);
  return { ui, frames, player, pointer, sample };
}
const tile = (
  <View
    id="tile"
    focusable
    onPress={() => {}}
    style={{ width: 80, height: 40, background: '#000000', borderWidth: 1, borderColor: '#000000' }}
    hoverStyle={{ background: '#ffffff', glow: { color: '#0000ff' } }}
    pressStyle={{ borderColor: '#ff0000' }}
  />
);
it('animates hover and press colors without another submission and retargets from presentation', async ({
  onTestFinished,
}) => {
  const { ui, frames, player, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  await ui.render(tile);
  pointer('pointermove', 10);
  ui.at(10);
  expect(player.running()).toBe(true);
  expect(nth(sample(10), 0)[5]).toBe(0);
  const middle = nth(nth(sample(60), 0), 5);
  expect(middle).toBeGreaterThan(0.4);
  expect(middle).toBeLessThan(0.6);
  expect(nth(sample(60, DrawOp.Glow), 0)[8]).toBeCloseTo(middle);
  const count = frames.length;
  ui.at(60);
  expect(frames).toHaveLength(count);
  pointer('pointerdown', 10);
  ui.at(60);
  expect(nth(sample(90, DrawOp.Ring), 0)[5]).toBeGreaterThan(0.4);
  pointer('pointerup', 10);
  pointer('pointermove', 100);
  ui.at(90);
  const before = nth(nth(sample(90), 0), 5);
  expect(before).toBeGreaterThan(middle);
  const stale = player.takeAnimationEvents();
  for (const event of stale) present(ui.root.animationEvent, 'animationEvent')(event);
  ui.at(91);
  expect(nth(sample(110), 0)[5]).toBeLessThan(before);
  expect(sample(110, DrawOp.Glow)).toHaveLength(1);
  player.sample(600);
  for (const event of player.takeAnimationEvents()) present(ui.root.animationEvent, 'animationEvent')(event);
  ui.at(600);
  expect(sample(600, DrawOp.Glow)).toHaveLength(0);
  expect(player.running()).toBe(false);
});
it('requires motion and explicit blend support', () => {
  const bridge = { drawVersion: 2, motionVersion: 1, blendVersion: 1, submit() {} };
  expect(nativeCommands(bridge, 1).blend).toBeTypeOf('function');
  for (const fallback of [{ drawVersion: 1 }, { motionVersion: 0 }, { blendVersion: 0 }]) {
    expect(nativeCommands({ ...bridge, ...fallback }, 1).blend).toBeUndefined();
  }
});
it('hands focus to another node and snaps outstanding states on reduction', async ({ onTestFinished }) => {
  const { ui, player, sample } = setup();
  onTestFinished(ui.destroy);
  await ui.render(
    <View>
      <View id="first" label="A" focusable style={{ width: 40, height: 20 }} />
      <View id="second" label="B" focusable style={{ width: 40, height: 20 }} />
    </View>,
  );
  expect(ui.root.focus('first')).toBe(true);
  ui.at(10);
  expect(nth(sample(60, DrawOp.Ring), 0)[8]).toBeCloseTo(0.5, 1);
  expect(ui.root.focus('second')).toBe(true);
  ui.at(60);
  const rings = sample(110, DrawOp.Ring);
  expect(rings).toHaveLength(2);
  expect(nth(rings, 0)[8]).toBeCloseTo(0.25, 1);
  expect(nth(rings, 1)[8]).toBeCloseTo(0.5, 1);
  ui.root.setReducedMotion(true);
  ui.at(110);
  const resting = sample(110, DrawOp.Ring);
  expect(resting).toHaveLength(1);
  expect(nth(resting, 0)[8]).toBe(1);
  expect(player.running()).toBe(false);
});
it.for(['overlap', 'geometry'])('keeps state %s on the local clock', async (reason, { onTestFinished }) => {
  const { ui, player, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  await ui.render(
    <View
      onPress={() => {}}
      style={{ width: 80, height: 40, background: '#000000' }}
      hoverStyle={{ background: '#ffffff', translateX: reason === 'geometry' ? 10 : undefined }}
      pressStyle={reason === 'overlap' ? { background: '#ff0000' } : undefined}
    />,
  );
  pointer('pointermove', 10);
  ui.at(10);
  expect(player.running()).toBe(false);
  ui.at(60);
  expect(nth(sample(60), 0)[5]).toBeCloseTo(0.5, 1);
  expect(nth(sample(60), 0)[1]).toBe(0);
  if (reason === 'geometry') expect(nth(sample(60, DrawOp.LayerOpen), 0)[2]).toBeCloseTo(5, 0);
});
it('mixes against the presented rather than target background under a radius patch', () => {
  const writer = capable(
    new RecordingRenderer({ version: 2, motion: true, blends: true, decorations: true }),
    'openLayer',
    'animate',
    'patch',
    'blend',
    'closeLayer',
  );
  const player = new LayerTimelinePlayer();
  const spec = { type: 'timing', duration: 100, curve: 'linear' } as const;
  writer.begin(120, 80, 0);
  writer.openLayer(1, {
    x: 0,
    y: 0,
    w: 60,
    h: 20,
    anchorX: 0.5,
    anchorY: 0.5,
    opacity: 1,
    translateX: 0,
    translateY: 0,
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    cornerRadius: 8,
    clip: false,
  });
  writer.animate({ layer: 1, property: 'background', from: [1, 0, 0, 1], target: [0, 0, 1, 1], spec });
  writer.animate({ layer: 1, property: 'cornerRadius', from: 0, target: 8, spec });
  writer.animate({ layer: 2, property: 'hover', from: 0, target: 1, spec });
  writer.patch('background');
  writer.blend({ node: 2, property: 'hover', model: 1, other: [0, 0, 1, 1] });
  writer.rect(0, 0, 60, 20, [0, 1, 0, 1], 8);
  writer.closeLayer();
  writer.end();
  player.submit(writer.frame);
  expect(Array.from(nth(commands(present(player.sample(50), 'sampled frame'), DrawOp.Rect), 0).slice(5, 10))).toEqual([
    0.25, 0.5, 0.25, 1, 4,
  ]);
  expect(Array.from(nth(commands(present(player.sample(100), 'sampled frame'), DrawOp.Rect), 0).slice(5, 10))).toEqual([
    0, 1, 0, 1, 8,
  ]);
});
it('retries a rejected handoff from the previously accepted model', async ({ onTestFinished }) => {
  let fail = true;
  const { ui, pointer, player, sample } = setup((frame) => {
    if (fail && frame.animations?.length) {
      fail = false;
      throw new Error('rejected');
    }
  });
  onTestFinished(ui.destroy);
  await ui.render(tile);
  pointer('pointermove', 10);
  expect(() => ui.at(10)).toThrow('rejected');
  ui.at(11);
  expect(player.running()).toBe(true);
  expect(nth(sample(11), 0)[5]).toBe(0);
  expect(nth(sample(61), 0)[5]).toBeCloseTo(0.5, 1);
});
it('rejects dangling or corrupt tags and animation owners missing from the model', () => {
  const writer = capable(
    new RecordingRenderer({ version: 2, motion: true, blends: true, decorations: true }),
    'blend',
    'animate',
  );
  const player = new LayerTimelinePlayer();
  writer.begin(120, 80, 0);
  writer.blend({ node: 1, property: 'focus', model: 1, other: [0, 0, 0, 0] });
  expect(() => writer.end()).toThrow('Dangling state blend');
  writer.begin(120, 80, 0);
  writer.animate({
    layer: 1,
    property: 'focus',
    from: 0,
    target: 1,
    spec: { type: 'timing', duration: 100, curve: 'linear' },
  });
  writer.rect(0, 0, 60, 20, [1, 1, 1, 1], 8);
  writer.end();
  expect(() => player.submit(writer.frame)).toThrow('Invalid layer animation target');
  writer.frame.commands[22] = 4;
  expect(() => player.submit(writer.frame)).toThrow('Invalid state blend');
});
it('shares a clock across primitives and combines state with an independently layered glow pulse', async ({
  onTestFinished,
}) => {
  const { ui, frames, player, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  await ui.render(
    <View
      onPress={() => {}}
      style={{ width: 80, height: 40, background: '#000000' }}
      hoverStyle={{ background: '#ffffff', glow: { color: '#ff0000', pulse: 0.7 } }}
    />,
  );
  pointer('pointermove', 10);
  ui.at(10);
  expect(
    frames
      .flatMap((f) => f.animations ?? [])
      .map((a) => a.property)
      .sort(),
  ).toEqual(['glowPulse', 'hover']);
  const mix = nth(nth(sample(60), 0), 5);
  const glow = nth(sample(60, DrawOp.Glow), 0);
  expect(glow[8]).toBeCloseTo(mix * (1 + 0.7 * Math.sin(2.2 * 0.06 + nth(glow, 11))), 4);
  await ui.render(<View />);
  expect(player.running()).toBe(false);
  for (const event of player.takeAnimationEvents()) present(ui.root.animationEvent, 'animationEvent')(event);
  expect(sample(65, DrawOp.Glow)).toHaveLength(0);
});
it('preserves standalone and combined blend record fields', () => {
  const writer = capable(new RecordingRenderer({ version: 2, motion: true, blends: true }), 'patch', 'blend');
  writer.begin(120, 80, 0);
  for (const patched of [false, true]) {
    if (patched) writer.patch('background', 0.25);
    writer.blend({ node: 9, property: 'hover', model: 1, other: [1, 0, 0, 1] });
    writer.rect(0, 0, 60, 20, [0, 1, 0, 1]);
  }
  writer.end();
  expect(Array.from(writer.frame.commands.slice(17, 24))).toEqual([1, 0, 0, 1, 9, 1, 1]);
  expect(Array.from(writer.frame.commands.slice(41, 48))).toEqual([1, 0, 0, 1, 9, 2 * 8 + 5, 0.25]);
});
it.for([DrawOp.Glyph, DrawOp.Image])(
  'tags the emitted color on textured primitive %i',
  async (op, { onTestFinished }) => {
    const { ui, frames, pointer, sample } = setup();
    onTestFinished(ui.destroy);
    const style = { width: 80, height: 40 };
    await ui.render(
      op === DrawOp.Glyph ? (
        <Text style={{ ...style, color: '#000000' }} onPress={() => {}} hoverStyle={{ color: '#ffffff' }}>
          ab
        </Text>
      ) : (
        <Image style={{ ...style, tint: '#000000' }} src="icon" onPress={() => {}} hoverStyle={{ tint: '#ffffff' }} />
      ),
    );
    pointer('pointermove', 10);
    ui.at(10);
    const rows = sample(60, op);
    expect(rows.length).toBeGreaterThan(0);
    expect(frames.flatMap((f) => f.animations ?? []).map((a) => a.property)).toEqual(['hover']);
    for (const row of rows) expect(row[5]).toBeCloseTo(0.5, 1);
  },
);

it('freezes a reversing hover on a retiring descendant instead of continuing its clock', async ({ onTestFinished }) => {
  const { ui, player, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  await ui.render(
    <View
      style={{ width: 80, height: 40 }}
      exit={{ opacity: 0, animation: { type: 'timing', duration: 1000, curve: 'linear' } }}
    >
      <View
        onPress={() => {}}
        style={{ width: 80, height: 40, background: '#000' }}
        hoverStyle={{ background: '#fff' }}
      />
    </View>,
  );
  pointer('pointermove', 10);
  ui.at(10);
  ui.at(60);
  pointer('pointermove', 110);
  ui.at(60);
  ui.at(90);
  const frozen = nth(nth(sample(90), 0), 5);
  expect(frozen).toBeGreaterThan(0.2);
  await ui.render(null);
  ui.at(250);
  expect(nth(nth(sample(250), 0), 5)).toBeCloseTo(frozen * 0.84, 4);
  expect(player.running()).toBe(false);
});

it('does not attach a retired hover clock to the replacement owner of a revived identity', async ({
  onTestFinished,
}) => {
  const { ui, player, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  const card = (
    <View
      key="card"
      onPress={() => {}}
      style={{ width: 80, height: 40, background: '#000' }}
      hoverStyle={{ background: '#fff', glow: { color: '#fff' } }}
      exit={{ opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } }}
    />
  );
  await ui.render(card);
  pointer('pointermove', 10);
  ui.at(10);
  expect(nth(sample(60), 0)[5]).toBeCloseTo(0.5, 1);
  ui.at(60);
  await ui.render(null);
  pointer('pointermove', 120);
  ui.at(65);
  const frozen = nth(nth(sample(65), 0), 5);
  expect(frozen).toBeCloseTo(0.475, 1);
  expect(nth(sample(65, DrawOp.Glow), 0)[8]).toBeCloseTo(frozen);
  await ui.render(card);
  expect(player.running()).toBe(false);
  expect(nth(sample(65), 0)[5]).toBeCloseTo(frozen);
  expect(nth(sample(65, DrawOp.Glow), 0)[8]).toBeCloseTo(frozen);
  ui.at(165);
  expect(nth(sample(165), 0)[5]).toBe(0);
  expect(sample(165, DrawOp.Glow)).toHaveLength(0);
});

it('does not restart the accepted clock after a rejected reversal is withdrawn', async ({ onTestFinished }) => {
  let fail = false;
  const { ui, pointer, frames, sample } = setup(() => {
    if (fail) throw Error('rejected');
  });
  onTestFinished(ui.destroy);
  await ui.render(tile);
  pointer('pointermove', 10);
  ui.at(10);
  const expected = nth(nth(sample(105), 0), 5);
  pointer('pointermove', 110);
  fail = true;
  expect(() => ui.at(60)).toThrow('rejected');
  fail = false;
  pointer('pointermove', 10);
  ui.at(70);
  expect(frames.at(-1)?.animations).toBeUndefined();
  expect(nth(sample(105), 0)[5]).toBeCloseTo(expected, 4);
});

it('hands a running hover back to local sampling without jumping to its endpoint', async ({ onTestFinished }) => {
  const { ui, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  const card = (local: boolean) => (
    <View
      onPress={() => {}}
      style={{ width: 80, height: 40, background: '#000' }}
      hoverStyle={{ background: '#fff', translateX: local ? 0 : undefined }}
    />
  );
  await ui.render(card(false));
  pointer('pointermove', 10);
  ui.at(10);
  ui.at(60);
  const presented = nth(nth(sample(60), 0), 5);
  await ui.render(card(true));
  expect(nth(sample(60), 0)[5]).toBeCloseTo(presented, 4);
  ui.at(100);
  expect(nth(sample(100), 0)[5]).toBeGreaterThan(presented);
  expect(nth(sample(100), 0)[5]).toBeLessThan(1);
});

it('retries a rejected exit after the original hover has completed', async ({ onTestFinished }) => {
  let fail = false;
  const { ui, pointer, sample, player } = setup(() => {
    if (fail) throw Error('rejected');
  });
  onTestFinished(ui.destroy);
  await ui.render(
    <View
      exit={{ opacity: 0, duration: 100 }}
      onPress={() => {}}
      style={{ width: 80, height: 40, background: '#000' }}
      hoverStyle={{ background: '#fff', glow: { color: '#fff' } }}
    />,
  );
  pointer('pointermove', 10);
  ui.at(10);
  ui.clock.set(60);
  fail = true;
  await expect(ui.render(null)).rejects.toThrow('rejected');
  fail = false;
  expect(nth(sample(500), 0)[5]).toBe(1);
  for (const e of player.takeAnimationEvents()) present(ui.root.animationEvent, 'animationEvent')(e);
  ui.at(500);
  expect(nth(sample(500), 0)[5]).toBe(1);
  expect(sample(500, DrawOp.Glow)[0]?.[8]).toBe(1);
});

it('revives from an interrupted presentation before an exit frame is accepted', async ({ onTestFinished }) => {
  let fail = false;
  const { ui, pointer, sample } = setup(() => {
    if (fail) throw Error('rejected');
  });
  onTestFinished(ui.destroy);
  const card = (
    <View
      key="card"
      exit={{ opacity: 0, duration: 100 }}
      onPress={() => {}}
      style={{ width: 80, height: 40, background: '#000' }}
      hoverStyle={{ background: '#fff', glow: { color: '#fff' } }}
    />
  );
  await ui.render(card);
  pointer('pointermove', 10);
  ui.at(10);
  ui.clock.set(60);
  fail = true;
  await expect(ui.render(null)).rejects.toThrow('rejected');
  fail = false;
  pointer('pointermove', 120);
  const color = nth(nth(sample(60), 0), 5);
  await ui.render(card);
  expect(nth(sample(60), 0)[5]).toBeCloseTo(color, 4);
  expect(sample(60, DrawOp.Glow)[0]?.[8]).toBeCloseTo(color, 4);
});

it('does not write a failed hover freeze into accepted local press colors', async ({ onTestFinished }) => {
  const { ui, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  await ui.render(
    <View
      exit={{ opacity: 0, duration: 100 }}
      onPress={() => {}}
      style={{ width: 80, height: 40, background: '#000', borderWidth: 1, borderColor: '#000' }}
      hoverStyle={{ background: '#fff' }}
      pressStyle={{ borderColor: '#f00', translateX: 0 }}
    />,
  );
  pointer('pointermove', 10);
  ui.at(10);
  pointer('pointerdown', 10);
  ui.at(20);
  ui.at(40);
  expect(nth(sample(40, DrawOp.Ring), 0)[5]).toBeGreaterThan(0);
  ui.clock.set(60);
  vi.spyOn(ui.renderer, 'submit').mockImplementationOnce(() => {
    throw Error('rejected');
  });
  await expect(ui.render(null)).rejects.toThrow('rejected');

  const presented = nth(nth(sample(90), 0), 5);
  expect(presented).toBeGreaterThan(0.6);
  ui.at(90);
  expect(nth(sample(90), 0)[5]).toBeCloseTo(presented, 4);
});

it.for(['hover', 'press'] as const)(
  'hands off a %s fade without reapplying the target to the primitive',
  async (property, { onTestFinished }) => {
    const { ui, pointer, sample, player, frames } = setup();
    onTestFinished(ui.destroy);
    const fade = { opacity: 0.5 };
    await ui.render(
      <View
        onPress={() => {}}
        style={{ width: 80, height: 40, background: '#f00' }}
        hoverStyle={property === 'hover' ? fade : undefined}
        pressStyle={property === 'press' ? fade : undefined}
      />,
    );
    pointer('pointermove', 10);
    if (property === 'press') pointer('pointerdown', 10);
    ui.at(10);
    const actions = frames.flatMap((f) => f.animations ?? []).filter((a) => a.property === 'opacity');
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ from: 1, target: 0.5 });
    const alpha = (ms: number) =>
      nth(
        present(
          sample(ms, DrawOp.LayerOpen).find((row) => row[1] === nth(actions, 0).layer),
          'sample match',
        ),
        8,
      );
    expect(alpha(10)).toBe(1);
    const between = alpha(50);
    expect(between).toBeGreaterThan(0.5);
    expect(between).toBeLessThan(1);
    expect(nth(sample(50), 0)[8]).toBe(1);
    expect(sample(50, DrawOp.LayerOpen).map((row) => row[8])).toEqual([1, between]);
    const count = frames.length;
    ui.at(50);
    expect(frames).toHaveLength(count);
    if (property === 'press') pointer('pointerup', 10);
    else pointer('pointermove', 120);
    ui.at(50);
    expect(alpha(50)).toBeCloseTo(between);
    expect(alpha(100)).toBeGreaterThan(between);
    player.sample(600);
    for (const event of player.takeAnimationEvents()) present(ui.root.animationEvent, 'animationEvent')(event);
    ui.at(600);
    expect(sample(600, DrawOp.LayerOpen).some((row) => row[1] === nth(actions, 0).layer)).toBe(false);
    expect(nth(sample(600), 0)[8]).toBe(1);
  },
);
it('keeps subtree alpha on the local group and never outsources a fade across the hit threshold', async ({
  onTestFinished,
}) => {
  const { ui, player, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  const style = { width: 80, height: 40, background: '#f00' };
  await ui.render(
    <View onPress={() => {}} style={style} hoverStyle={{ opacity: 0.5 }}>
      <View style={style} />
    </View>,
  );
  pointer('pointermove', 10);
  ui.at(10);
  ui.at(60);
  expect(player.running()).toBe(false);
  expect(sample(60).map((row) => row[8])).toEqual([1, 1]);
  expect(nth(sample(60, DrawOp.LayerOpen), 0)[8]).toBeCloseTo(0.75, 1);
  await ui.render(<View key="zero" onPress={() => {}} style={style} hoverStyle={{ opacity: 0 }} />);
  pointer('pointermove', 10);
  ui.at(80);
  ui.at(130);
  expect(player.running()).toBe(false);
  expect(nth(sample(130, DrawOp.LayerOpen), 0)[8]).toBeCloseTo(0.5, 1);
});
it('drops a retained fade on reduction, returning opacity to the promoted group', async ({ onTestFinished }) => {
  const { ui, player, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  await ui.render(
    <View
      layer
      onPress={() => {}}
      style={{ width: 80, height: 40, opacity: 0.8, background: '#f00' }}
      hoverStyle={{ opacity: 0.3 }}
    />,
  );
  pointer('pointermove', 10);
  ui.at(10);
  expect(sample(10, DrawOp.LayerOpen)).toHaveLength(2);
  expect(nth(sample(10, DrawOp.LayerOpen), 1)[8]).toBeCloseTo(0.8);
  expect(nth(sample(60, DrawOp.LayerOpen), 1)[8]).toBeCloseTo(0.55, 1);
  ui.root.setReducedMotion(true);
  ui.at(60);
  expect(player.running()).toBe(false);
  expect(sample(60, DrawOp.LayerOpen)).toHaveLength(1);
  expect(nth(sample(60, DrawOp.LayerOpen), 0)[8]).toBeCloseTo(0.3);
});
it('releases the old layer when a new style replaces a running fade', async ({ onTestFinished }) => {
  const { ui, player, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  const tile = (opacity: number) => (
    <View onPress={() => {}} style={{ width: 80, height: 40, background: '#f00' }} hoverStyle={{ opacity }} />
  );
  await ui.render(tile(0.6));
  pointer('pointermove', 10);
  ui.at(10);
  expect(player.running()).toBe(true);
  // The local painter inherits the running clock, not its future endpoint.
  ui.at(60);
  const progress = (1 - nth(nth(sample(60, DrawOp.LayerOpen), 1), 8)) / 0.4;
  await ui.render(tile(0.2));
  expect(sample(60, DrawOp.LayerOpen)).toHaveLength(1);
  expect(nth(sample(60, DrawOp.LayerOpen), 0)[8]).toBeCloseTo(1 - 0.8 * progress, 4);
  expect(player.running()).toBe(false);
  ui.at(500);
  expect(nth(sample(500, DrawOp.LayerOpen), 0)[8]).toBeCloseTo(0.2);
});
it('respects inherited translucency even when a parent groups its content', async ({ onTestFinished }) => {
  const { ui, player, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  await ui.render(
    <View style={{ width: 100, height: 60, opacity: 0.5, scaleX: 1 }}>
      <View style={{ width: 80, height: 40, background: '#000' }} onPress={() => {}} hoverStyle={{ opacity: 0.5 }} />
    </View>,
  );
  pointer('pointermove', 10);
  ui.at(10);
  ui.at(60);
  expect(player.running()).toBe(false);
  expect(sample(60, DrawOp.LayerOpen).map((row) => row[8])).toEqual([0.5, expect.closeTo(0.75, 1)]);
});

it('starts an exit from the painted hover fade, not its model target', async ({ onTestFinished }) => {
  const { ui, player, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  await ui.render(
    <View
      onPress={() => {}}
      style={{ width: 80, height: 40, background: '#000' }}
      hoverStyle={{ opacity: 0.5 }}
      exit={{ opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } }}
    />,
  );
  pointer('pointermove', 10);
  ui.at(10);
  ui.at(60);
  await ui.render(null);
  expect(nth(sample(60, DrawOp.LayerOpen), 0)[8]).toBeCloseTo(0.75, 1);
  expect(player.running()).toBe(false);
  ui.at(110);
  expect(nth(sample(110, DrawOp.LayerOpen), 0)[8]).toBeCloseTo(0.375, 1);
});

it('keeps focus and its release under the same hover opacity as the fill', async ({ onTestFinished }) => {
  const { ui, player, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  await ui.render(
    <View
      id="btn"
      label="Button"
      focusable
      onPress={() => {}}
      style={{ width: 80, height: 40, opacity: 0.2, background: '#000' }}
      hoverStyle={{ opacity: 1 }}
    />,
  );
  const alpha = (ms: number) => sample(ms, DrawOp.LayerOpen).reduce((v, r) => v * nth(r, 8), 1);
  pointer('pointermove', 10);
  ui.at(0);
  ui.at(40);
  const before = alpha(40);
  expect(before).toBeGreaterThan(0.2);
  expect(before).toBeLessThan(1);
  expect(ui.root.focus('btn')).toBe(true);
  ui.at(40);
  expect(alpha(40)).toBeCloseTo(before);
  player.sample(700);
  for (const e of player.takeAnimationEvents()) present(ui.root.animationEvent, 'animationEvent')(e);
  ui.at(700);
  ui.host.focus(undefined);
  ui.at(700);
  ui.at(710);
  pointer('pointermove', 110);
  ui.at(710);
  const frame = present(player.sample(750), 'sampled frame');
  // The extra fade layer must enclose both primitives, even during a focus release.
  const ops = Array.from({ length: frame.commands.length / stride }, (_, i) => frame.commands[i * stride]);
  expect(ops).toEqual([
    DrawOp.LayerOpen,
    DrawOp.LayerOpen,
    DrawOp.Rect,
    DrawOp.Ring,
    DrawOp.LayerClose,
    DrawOp.LayerClose,
  ]);
});

it('freezes and resumes a child fade from its host sample when a keyed ancestor exits', async ({ onTestFinished }) => {
  const { ui, player, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  const card = (
    <View
      key="card"
      style={{ width: 80, height: 40 }}
      exit={{ opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } }}
    >
      <View onPress={() => {}} style={{ width: 80, height: 40, background: '#fff' }} hoverStyle={{ opacity: 0.5 }} />
    </View>
  );
  const alpha = (ms: number) =>
    sample(ms, DrawOp.LayerOpen).reduce((v, r) => v * nth(r, 8), nth(nth(sample(ms), 0), 8));
  await ui.render(card);
  pointer('pointermove', 10);
  ui.at(10);
  ui.at(60);
  const frozen = alpha(60);
  expect(frozen).toBeCloseTo(0.75, 1);
  await ui.render(null);
  pointer('pointermove', 120);
  expect(alpha(60)).toBeCloseTo(frozen);
  expect(player.running()).toBe(false);
  ui.at(110);
  expect(alpha(110)).toBeCloseTo(frozen * 0.5);
  await ui.render(card);
  expect(alpha(110)).toBeCloseTo(frozen * 0.5);
  ui.at(210);
  expect(alpha(210)).toBeCloseTo(1);
});

it('recovers a keyed child fade even before the first exit frame was accepted', async ({ onTestFinished }) => {
  const { ui, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  const card = (
    <View key="card" exit={{ opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } }}>
      <View onPress={() => {}} style={{ width: 80, height: 40, background: '#fff' }} hoverStyle={{ opacity: 0.5 }} />
    </View>
  );
  const alpha = (time: number) =>
    sample(time, DrawOp.LayerOpen).reduce((a, row) => a * nth(row, 8), nth(nth(sample(time), 0), 8));
  await ui.render(card);
  pointer('pointermove', 10);
  ui.at(10);
  ui.clock.set(60);
  vi.spyOn(ui.renderer, 'submit').mockImplementationOnce(() => {
    throw Error('rejected');
  });
  await expect(ui.render(null)).rejects.toThrow('rejected');
  pointer('pointermove', 120);
  const presented = alpha(60);
  expect(presented).toBeCloseTo(0.75, 1);
  await ui.render(card);
  expect(alpha(60)).toBeCloseTo(presented, 4);
  ui.at(110);
  expect(alpha(110)).toBeCloseTo((presented + 1) / 2, 4);
});

it('ignores a rejected exit sample after the handed-off fade reaches its endpoint', async ({ onTestFinished }) => {
  const { ui, pointer, sample, player } = setup();
  onTestFinished(ui.destroy);
  const tile = (armed: boolean) => (
    <View
      onPress={() => {}}
      exit={armed ? { opacity: 0, duration: 100 } : undefined}
      style={{ width: 80, height: 40, background: '#fff' }}
      hoverStyle={{ opacity: 0.5 }}
    />
  );
  await ui.render(tile(false));
  pointer('pointermove', 10);
  ui.at(10);
  ui.clock.set(60);
  vi.spyOn(ui.renderer, 'submit').mockImplementationOnce(() => {
    throw Error('rejected');
  });
  await expect(ui.render(tile(true))).rejects.toThrow('rejected');
  vi.spyOn(ui.renderer, 'submit').mockImplementationOnce(() => {
    throw Error('rejected');
  });
  await expect(ui.render(null)).rejects.toThrow('rejected');
  player.sample(500);
  for (const e of player.takeAnimationEvents()) ui.root.animationEvent?.(e);
  ui.at(500);
  expect(nth(sample(500, DrawOp.LayerOpen), 0)[8]).toBeCloseTo(0.5);
});

it('does not substitute the model opacity when a transaction settled away from its target', async ({
  onTestFinished,
}) => {
  const { ui, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  let change!: (opacity: number) => void;
  function Tile() {
    const [opacity, set] = useState(0.7);
    change = set;
    return (
      <View
        onPress={() => {}}
        style={{ width: 80, height: 40, background: '#fff', opacity }}
        hoverStyle={{ opacity: 0.3 }}
      />
    );
  }
  const alpha = (time: number) =>
    sample(time, DrawOp.LayerOpen).reduce((a, row) => a * nth(row, 8), nth(nth(sample(time), 0), 8));
  await ui.render(<Tile />);
  withAnimation({ duration: 100, curve: 'linear', repeat: 1, autoreverse: true }, () => change(1));
  ui.at(10);
  ui.at(210);
  expect(alpha(210)).toBeCloseTo(0.7);
  pointer('pointermove', 10);
  ui.at(220);
  expect(alpha(220)).toBeCloseTo(0.7);
  ui.at(270);
  expect(alpha(270)).toBeCloseTo(0.5, 1);
});

it('keeps directly styled platform editors synchronized with their fill', async ({ onTestFinished }) => {
  const { ui, pointer, sample } = setup();
  onTestFinished(ui.destroy);
  const props = { onPress: () => {}, hoverStyle: { opacity: 0.5 } };
  await ui.render(
    <TextInput
      {...props}
      label="Input"
      value="Draft"
      onValueChange={() => {}}
      style={{ width: 80, height: 40, background: '#fff' }}
    />,
  );
  pointer('pointermove', 10);
  ui.at(10);
  ui.at(60);
  const alpha = sample(60, DrawOp.LayerOpen).reduce((a, row) => a * nth(row, 8), nth(nth(sample(60), 0), 8));
  expect(alpha).toBeCloseTo(0.75, 1);
  expect(ui.host.semantics.find((n) => n.editor)?.opacity).toBeCloseTo(alpha, 4);
});

it('keeps hit testing on the painter when inherited alpha would cross the cutoff', async ({ onTestFinished }) => {
  const { ui, pointer, player } = setup();
  onTestFinished(ui.destroy);
  await ui.render(
    <View style={{ width: 100, height: 60, scaleX: 1, opacity: 0.5 }}>
      <View onPress={() => {}} style={{ width: 80, height: 40, background: '#fff' }} pressStyle={{ opacity: 0.005 }} />
    </View>,
  );
  const hit = () => ui.root.isPointerOverUI({ x: 10, y: 15 });
  expect(hit()).toBe(true);
  pointer('pointerdown', 10);
  ui.at(10);
  expect(player.running()).toBe(false);
  ui.at(500);
  expect(hit()).toBe(false);
  pointer('pointerup', 10);
  ui.at(510);
  ui.at(1000);
  expect(hit()).toBe(true);
});

it('keeps an accepted fade clock and breathing ancestor through a rejected reversal', async ({ onTestFinished }) => {
  const { ui, pointer, frames, sample } = setup();
  onTestFinished(ui.destroy);
  await ui.render(
    <View style={{ width: 100, height: 40, breathe: 0.25 }}>
      <View style={{ width: 80, height: 40, background: '#fff' }} onPress={() => {}} hoverStyle={{ opacity: 0.5 }} />
    </View>,
  );
  pointer('pointermove', 10);
  ui.at(10);
  const layers = sample(60, DrawOp.LayerOpen);
  expect(layers).toHaveLength(4);
  const fade = nth(layers, 3)[1];
  const before = nth(nth(layers, 3), 8);
  expect(before).toBeCloseTo(0.75, 1);
  pointer('pointermove', 120);
  vi.spyOn(ui.renderer, 'submit').mockImplementationOnce(() => {
    throw Error('rejected');
  });
  expect(() => ui.at(60)).toThrow('rejected');
  pointer('pointermove', 10);
  ui.at(75);
  expect(frames.at(-1)?.animations?.some((change) => change.layer === fade) ?? false).toBe(false);
  const after = sample(80, DrawOp.LayerOpen);
  expect(nth(after, 3)[8]).toBeLessThan(before);
  expect(nth(after, 1)[8]).not.toBe(nth(layers, 1)[8]);
});
