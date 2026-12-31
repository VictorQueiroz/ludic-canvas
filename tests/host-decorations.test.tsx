import { createRef, useState } from 'react';
import { FixedLayout } from './support/fixed-layout.ts';
import { expect, it, vi, onTestFinished as cleanup } from 'vitest';
import {
  View,
  TextInput,
  TextArea,
  animate,
  withAnimation,
  createTimeline,
  createHeadlessHost,
  createPortableUI,
  CommandRenderer,
  FontBook,
  type NodeHandle,
  Line,
  DrawOp,
  defaultPlatformMotion,
  LayerTimelinePlayer,
  RecordingRenderer,
  type DrawFrame,
} from '../src/core.ts';
import { nativeCommands } from '../src/platform/native-commands.ts';
import { NativeScrollPresentation } from '../src/platform/native-scroll.ts';
import type { HostNode } from '../src/runtime/nodes.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';

const motion = (animationScale: number) => ({ ...defaultPlatformMotion, animationScale });
const scene = (speed = -15) => (
  <View style={{ width: 80, height: 40, background: '#fff', breathe: 0.5, glow: { color: '#ff0000', pulse: 0.7 } }}>
    <Line from={[0, 10]} to={[40, 10]} speed={speed} width={2} dash={12} />
    <View style={{ width: 100, height: 8 }} progressBar={{ color: '#ff0000' }} />
    <View style={{ width: 20, height: 20 }} progressRing={{ color: '#ff0000' }} />
  </View>
);

function setup(decorations = true, arcs = true) {
  const player = new LayerTimelinePlayer();
  const frames: DrawFrame[] = [];
  class Renderer extends RecordingRenderer {
    override end() {
      super.end();
      player.submit(this.frame);
      frames.push(this.frame);
    }
  }
  const renderer = new Renderer({ version: 2, motion: true, arcs, decorations });
  const ui = createMotionHarness({ retainFrame: true, renderer, start: 1234, motion: motion(2) });
  return { ui, frames, player };
}
it('retains decorations without painter ticks and samples each absolute phase on the host', async ({
  onTestFinished,
}) => {
  const { ui, frames, player } = setup();
  onTestFinished(ui.destroy);
  await ui.render(scene());
  expect(player.running()).toBe(true);
  const changes = frames.flatMap((f) => f.animations ?? []);
  expect(changes.map((c) => c.property).sort()).toEqual([
    'dashOffset',
    'glowPulse',
    'opacity',
    'rotation',
    'transform',
  ]);
  const count = frames.length;
  ui.at(1500);
  expect(frames).toHaveLength(count);
  for (const ms of [1234, 1500, 4000, 14893]) {
    const frame = present(player.sample(ms), 'sampled frame');
    const layer = (name: string) =>
      present(
        commands(frame, DrawOp.LayerOpen).find((row) => row[1] === changes.find((c) => c.property === name)?.layer),
        'commands match',
      );
    const glow = nth(commands(frame, DrawOp.Glow), 0);
    const seconds = ms / 2000;
    expect(layer('opacity')[8]).toBeCloseTo(1 - 0.25 * (1 + Math.sin(1.3 * seconds + nth(glow, 11))), 2);
    expect(glow[10]).toBe(0);
    expect(glow[8]).toBeCloseTo(1 + 0.7 * Math.sin(2.2 * seconds + nth(glow, 11)), 4);
    expect(nth(nth(commands(frame, DrawOp.Line), 0), 11) * frame.time).toBeCloseTo((-15 * seconds) % 12, 4);
    expect(layer('rotation')[13]).toBeCloseTo((((ms / 2) % 900) / 900) * Math.PI * 2, 4);
    if (ms === 4000) expect([...layer('transform').slice(9, 13)]).toEqual([50, 0, 3, 1]);
  }
});
it('retargets changed loops only, drops absent layers and restarts on the scaled clock', async ({ onTestFinished }) => {
  const { ui, frames, player } = setup();
  onTestFinished(ui.destroy);
  await ui.render(scene());
  frames.length = 0;
  await ui.render(scene(25));
  expect(frames.flatMap((f) => f.animations ?? []).map((c) => c.property)).toEqual(['dashOffset']);
  const dash = (ms: number) =>
    (nth(nth(commands(present(player.sample(ms), 'sampled frame'), DrawOp.Line), 0), 11) * ms) / 1000;
  expect(dash(1333)).toBeCloseTo(((25 * 1.333) / 2) % 12, 4);
  ui.root.setMotion(motion(1));
  ui.at(1500);
  expect(dash(1500)).toBeCloseTo((25 * 1.5) % 12, 4);
  ui.root.setReducedMotion(true);
  ui.at(1600);
  const reduced = present(player.sample(2000), 'sampled frame');
  // The ordinary promoted view survives; only the bar pulse and ring rotation repeat.
  expect(commands(reduced, DrawOp.LayerOpen).map((row) => row[8])).toEqual([1, 0.25, 1]);
  expect(dash(2000)).toBe(0);
  ui.root.setMotion(motion(0));
  ui.at(2000);
  expect(player.running()).toBe(false);
  ui.root.setMotion(motion(1));
  ui.root.setReducedMotion(false);
  ui.at(2100);
  expect(player.running()).toBe(true);
  await ui.render(null);
  expect(player.running()).toBe(false);
});
it('requires explicit decoration support on a motion-capable surface', async ({ onTestFinished }) => {
  const { ui, player } = setup(false);
  onTestFinished(ui.destroy);
  const fallback = await ui.render(scene());
  // Without host effects, breathing still updates the ordinary promoted view.
  const layers = commands(fallback, DrawOp.LayerOpen);
  expect(layers).toHaveLength(1);
  expect(fallback.animations).toBeUndefined();
  expect(nth(layers, 0)[8]).toBeCloseTo(1 - 0.25 * (1 + Math.sin((1.3 * 1.234) / 2 + nth(nth(layers, 0), 1))), 5);
  expect(player.running()).toBe(false);
  const bridge = { submit() {}, drawVersion: 2, motionVersion: 1, effectsVersion: 1 };
  expect(nativeCommands(bridge, 1).beginLoop).toBeTypeOf('function');
  for (const change of [{ drawVersion: 1 }, { motionVersion: 0 }, { effectsVersion: 2 }]) {
    expect(nativeCommands({ ...bridge, ...change }, 1).beginLoop).toBeUndefined();
  }
});

it('keeps breathing separate from explicit placement and stops when the layer is invisible', async ({
  onTestFinished,
}) => {
  const { ui, player } = setup();
  onTestFinished(ui.destroy);
  const card = (opacity: number) => (
    <View layer style={{ left: 27, top: 13, width: 40, height: 20, background: '#ff0000', breathe: 0.5, opacity }} />
  );
  await ui.render(card(1));
  const active = commands(present(player.sample(1500), 'sampled frame'), DrawOp.LayerOpen);
  expect(active).toHaveLength(2);
  expect(active.filter((row) => row[2] === 27 && row[3] === 13)).toHaveLength(1);
  expect(active.filter((row) => nth(row, 8) < 1)).toHaveLength(1);
  await ui.render(card(0));
  expect(player.running()).toBe(false);
  expect(commands(present(player.sample(1600), 'sampled frame'), DrawOp.LayerOpen)).toHaveLength(0);
  await ui.render(card(1));
  expect(player.running()).toBe(true);
});

it('only delegates ring rotation with native arcs and otherwise repaints the fallback spans', async ({
  onTestFinished,
}) => {
  const { ui, player, frames } = setup(true, false);
  onTestFinished(ui.destroy);
  const first = await ui.render(<View style={{ width: 32, height: 32 }} progressRing={{ color: '#fff' }} />);
  const initial = commands(first, DrawOp.Rect);
  expect(initial.length).toBeGreaterThan(1);
  expect(player.running()).toBe(false);
  const count = frames.length;
  const moved = ui.at(1490);
  expect(frames.length).toBeGreaterThan(count);
  expect(commands(moved, DrawOp.Rect)).not.toEqual(initial);
  expect(commands(moved, DrawOp.LayerOpen)).toHaveLength(0);
});

it('keeps displacement and transformed placement out of the independent pulse clock', async ({ onTestFinished }) => {
  const { ui, player, frames } = setup();
  onTestFinished(ui.destroy);
  const panel = (rotate: number, offsetY: number) => (
    <View style={{ width: 40, height: 20, rotate, scaleX: 2, glow: { color: '#fff', pulse: 0.5, offsetY } }} />
  );
  await ui.render(panel(0.25, 7));
  const first = present(player.sample(1234), 'sampled frame');
  const placement = nth(commands(first, DrawOp.LayerOpen), 0);
  expect([...placement.slice(11, 14)]).toEqual([2, 1, 0.25]);
  expect(nth(commands(first, DrawOp.Glow), 0)[2]).toBe(17);
  frames.length = 0;
  await ui.render(panel(0.5, -4));
  const changed = present(player.sample(1600), 'sampled frame');
  expect(nth(commands(changed, DrawOp.LayerOpen), 0)[13]).toBe(0.5);
  const glow = nth(commands(changed, DrawOp.Glow), 0);
  expect(glow[2]).toBe(6);
  expect(glow[8]).toBeCloseTo(1 + 0.5 * Math.sin(2.2 * 0.8 + nth(glow, 11)), 4);
  expect(frames.flatMap((f) => f.animations ?? [])).toEqual([]);
});

it('composes breathing with an exit and drops the decorative clock with the retained node', async ({
  onTestFinished,
}) => {
  const { ui, player } = setup();
  onTestFinished(ui.destroy);
  await ui.render(
    <View
      onPress={() => {}}
      style={{ width: 80, height: 40, breathe: 0.5, background: '#fff' }}
      exit={{ opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } }}
    />,
  );
  await ui.render(null);
  ui.at(1334);
  expect(ui.root.isPointerOverUI({ x: 10, y: 10 })).toBe(false);
  const layers = commands(present(player.sample(1334), 'sampled frame'), DrawOp.LayerOpen);
  expect(layers).toHaveLength(2);
  expect(nth(layers, 0)[8]).toBeCloseTo(0.5);
  expect(nth(layers, 1)[8]).toBeLessThan(1);
  ui.at(1434);
  expect(commands(present(player.sample(1434), 'sampled frame'), DrawOp.LayerOpen)).toHaveLength(0);
  expect(player.running()).toBe(false);
});

it.each([1, 0.5])('rebuilds hit regions through the invisible part of a breath (%s)', async (breathe) => {
  const { ui, player } = setup();
  cleanup(ui.destroy);
  await ui.render(
    <View style={{ width: 80, height: 40, breathe }}>
      <View style={{ width: 80, height: 40, opacity: breathe === 1 ? 1 : 0.005 }} onPress={() => {}} />
    </View>,
  );
  const phase = nth(nth(commands(present(player.sample(1234), 'sampled frame'), DrawOp.LayerOpen), 0), 1);
  const trough = ((Math.PI / 2 - phase + 2 * Math.PI) * 2000) / 1.3;
  const hit = () => ui.root.isPointerOverUI({ x: 10, y: 10 });
  ui.at(trough);
  expect(hit()).toBe(false);
  ui.at(trough + (Math.PI * 2000) / 1.3);
  expect(hit()).toBe(true);
});

it('targets a background timeline past a nested glow pulse', async ({ onTestFinished }) => {
  const host = createHeadlessHost({ width: 100, height: 60 });
  host.presentedTransforms = () => undefined;
  const player = new LayerTimelinePlayer();
  const renderer = new CommandRenderer((frame) => player.submit(frame), {
    version: 2,
    motion: true,
    timelines: true,
    decorations: true,
  });
  const ui = createPortableUI({ host, renderer, fonts: new FontBook(), layout: new FixedLayout() });
  onTestFinished(() => ui.destroy());
  const ref = createRef<NodeHandle>();
  ui.render(
    <View ref={ref} style={{ width: 80, height: 40, background: '#000', glow: { color: '#fff', pulse: 0.5 } }} />,
  );
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame(0);
  const timeline = createTimeline(
    animate(ref, { background: '#f00' }, { type: 'timing', duration: 100, curve: 'linear' }),
  );
  timeline.play();
  ui.frame(0);
  expect(nth(commands(present(player.sample(50), 'sampled frame'), DrawOp.Rect), 0)[5]).toBeCloseTo(0.5);
  expect(nth(commands(present(player.sample(100), 'sampled frame'), DrawOp.Rect), 0)[5]).toBeCloseTo(1);
});

it('checks timeline opacity before delegating a breath across the hit threshold', async ({ onTestFinished }) => {
  const { ui, player } = setup();
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  await ui.render(<View ref={ref} style={{ width: 80, height: 40, breathe: 0.5 }} onPress={() => {}} />);
  const id = nth(nth(commands(present(player.sample(1234), 'sampled frame'), DrawOp.LayerOpen), 0), 1);
  const action = createTimeline(
    animate(ref, { opacity: [0.005, 0.005] }, { type: 'timing', duration: 30000, curve: 'linear' }),
  );
  action.play();
  ui.at(1234);
  const trough = ((Math.PI / 2 - id + 2 * Math.PI) * 2000) / 1.3;
  ui.at(trough);
  expect(ui.root.isPointerOverUI({ x: 10, y: 10 })).toBe(false);
  ui.at(trough + (Math.PI * 2000) / 1.3);
  expect(ui.root.isPointerOverUI({ x: 10, y: 10 })).toBe(true);
});

it('keeps the last accepted dash and glow parameters on a rejected replacement and retires their clocks', async ({
  onTestFinished,
}) => {
  const { ui, player } = setup();
  onTestFinished(ui.destroy);
  const tile = (color: string, speed: number) => (
    <View
      key="card"
      exit={{ opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } }}
      style={{ width: 90, height: 40, rotate: 0.25 }}
    >
      <View key={color} style={{ width: 80, height: 40, glow: { color, pulse: 0.5 } }}>
        <Line from={[0, 10]} to={[40, 10]} speed={speed} width={2} dash={12} />
      </View>
    </View>
  );
  await ui.render(tile('#ff0000', -15));
  vi.spyOn(ui.renderer, 'submit').mockImplementationOnce(() => {
    throw Error('rejected');
  });
  await expect(ui.render(tile('#0000ff', 25))).rejects.toThrow('rejected');
  await ui.render(null);
  ui.at(1334);
  const frame = present(player.sample(1334), 'sampled frame');
  const glow = nth(commands(frame, DrawOp.Glow), 0);
  expect(glow[7]).toBe(0);
  expect(glow[5]).toBeCloseTo(1 + 0.5 * Math.sin(2.2 * 0.667 + nth(glow, 11)), 4);
  expect(nth(nth(commands(frame, DrawOp.Line), 0), 11) * frame.time).toBeCloseTo(-15 * 0.667, 4);
  expect(nth(commands(frame, DrawOp.LayerOpen), 0)[13]).toBe(0.25);
  expect(nth(commands(frame, DrawOp.LayerOpen), 0)[8]).toBe(0.5);
  ui.at(1434);
  expect(player.running()).toBe(false);
});

it('keeps a keyed return below the hit threshold through the trough of its first breath', async ({
  onTestFinished,
}) => {
  const { ui, player } = setup();
  onTestFinished(ui.destroy);
  const card = (opacity: number) => (
    <View
      key="card"
      onPress={() => {}}
      style={{ width: 80, height: 40, breathe: 0.5, opacity }}
      exit={{ opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } }}
    />
  );
  await ui.render(card(0.005));
  const id = nth(nth(commands(present(player.sample(1234), 'sampled frame'), DrawOp.LayerOpen), 0), 1);
  const trough = ((Math.PI / 2 - id + 2 * Math.PI) * 2000) / 1.3;
  ui.clock.set(trough);
  await ui.render(null);
  await ui.render(card(1));
  const hit = () => ui.root.isPointerOverUI({ x: 10, y: 10 });
  expect(hit()).toBe(false);
  ui.at(trough + 200);
  expect(hit()).toBe(true);
});

it.each(['input', 'area'])('keeps a breathing %s in phase with its platform editor', async (kind) => {
  const { ui, player } = setup();
  cleanup(ui.destroy);
  const props = { label: 'Field', value: 'Draft', onValueChange: () => {} };
  const fields = (shown: boolean) => (
    <View style={{ width: 100, height: 60, background: '#fff', breathe: 0.5 }}>
      {shown && (
        <View style={{ opacity: 0.8 }}>
          {kind === 'input' ? <TextInput {...props} /> : <TextArea {...props} style={{ height: 40, breathe: 0.25 }} />}
        </View>
      )}
    </View>
  );
  await ui.render(fields(false));
  expect(player.running()).toBe(true);
  await ui.render(fields(true));
  for (const time of [1234, 2000]) {
    ui.at(time);
    const layers = commands(present(player.sample(time), 'sampled frame'), DrawOp.LayerOpen);
    const factor = (amplitude: number, id: number) => 1 - amplitude * 0.5 * (1 + Math.sin((1.3 * time) / 2000 + id));
    const expected =
      factor(0.5, nth(nth(layers, 0), 1)) * 0.8 * (kind === 'area' ? factor(0.25, nth(nth(layers, 1), 1)) : 1);
    const editor = ui.host.semantics.find((node) => node.editor);
    expect(editor?.opacity).toBeCloseTo(expected, 5);
    expect(player.running()).toBe(false);
  }
  await ui.render(fields(false));
  expect(player.running()).toBe(true);
});

it('keeps separately presented scroll contents on the same breathing clock as their canvas parent', async ({
  onTestFinished,
}) => {
  const presentation = new NativeScrollPresentation(
    () => {},
    () => undefined,
    () => {},
  );
  const renderer = new RecordingRenderer({ version: 2, motion: true, decorations: true });
  const ui = createMotionHarness({ renderer, presentation });
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  await ui.render(
    <View style={{ width: 100, height: 100, breathe: 0.5 }}>
      <View ref={ref} style={{ overflow: 'scroll', height: 50 }}>
        <View style={{ height: 200, background: '#ffffff' }} />
      </View>
    </View>,
  );
  const node = ref.current as HostNode;
  // An active scroll presentation paints the children outside the retained list.
  presentation.active.add(node);
  const id = present(node.parent, 'parent').id;
  for (const time of [1000, 1400]) {
    ui.at(time);
    expect(node.paintedOpacity).toBeCloseTo(1 - 0.25 * (1 + Math.sin((1.3 * time) / 1000 + id)), 5);
  }
});

it('resubmits a locally sampled breath after the last descendant tween settles during traversal', async ({
  onTestFinished,
}) => {
  const { ui, player, frames } = setup();
  onTestFinished(ui.destroy);
  let fade!: (opacity: number) => void;
  function Card() {
    const [opacity, setOpacity] = useState(1);
    fade = setOpacity;
    return (
      <View style={{ width: 80, height: 40, breathe: 0.5 }}>
        <View style={{ width: 40, height: 20, background: '#fff', opacity }} />
      </View>
    );
  }
  await ui.render(<Card />);
  expect(player.running()).toBe(true);
  withAnimation({ duration: 100, curve: 'linear' }, () => fade(0.5));
  ui.at(1250);
  expect(player.running()).toBe(false);
  ui.at(1450);
  expect(nth(commands(present(player.sample(1450), 'sampled frame'), DrawOp.Rect), 0)[8]).toBeCloseTo(0.5);
  const count = frames.length;
  ui.at(1460);
  expect(frames.length).toBeGreaterThan(count);
  expect(player.running()).toBe(true);
  ui.at(1500);
  expect(frames).toHaveLength(count + 1);
  const layers = commands(present(player.sample(1600), 'sampled frame'), DrawOp.LayerOpen);
  expect(nth(layers, 1)[8]).toBeCloseTo(1 - 0.25 * (1 + Math.sin(1.3 * 0.8 + nth(nth(layers, 0), 1))), 2);
});

it.each(['dash', 'glow'])('keeps local %s active on a retaining surface without hosted clocks', async (effect) => {
  const { ui, frames } = setup(false);
  cleanup(ui.destroy);
  await ui.render(
    effect === 'dash' ? (
      <Line from={[0, 0]} to={[10, 10]} dash={10} speed={4} />
    ) : (
      <View style={{ width: 40, height: 20, glow: { color: '#fff', pulse: 0.5 } }} />
    ),
  );
  const count = frames.length;
  ui.at(1300);
  expect(frames).toHaveLength(count + 1);
  ui.root.setReducedMotion(true);
  ui.at(1400);
  const reduced = frames.length;
  ui.at(1500);
  expect(frames).toHaveLength(reduced);
});

it.each(['bar', 'ring'])('retains a delegated %s even when its layer takes the last id', async (effect) => {
  const { ui, player, frames } = setup();
  cleanup(ui.destroy);
  const ref = createRef<NodeHandle>();
  const tile = (active: boolean) => (
    <View
      ref={ref}
      style={{ width: 40, height: 20 }}
      progressRing={active && effect === 'ring' ? {} : undefined}
      progressBar={active && effect === 'bar' ? {} : undefined}
    />
  );
  await ui.render(tile(false));
  (ref.current as HostNode).ctx.nextNodeId = 0xfffffe;
  await ui.render(tile(true));
  expect(player.running()).toBe(true);
  const count = frames.length;
  ui.at(1500);
  expect(frames).toHaveLength(count);
  expect(player.running()).toBe(true);
});
