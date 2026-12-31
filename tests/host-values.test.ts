import { expect, it, vi } from 'vitest';
import { CommandRenderer, DrawOp, LayerTimelinePlayer, LayerValuePlayer, RecordingRenderer } from '../src/core.ts';
import { AnimatedValueSystem, AnimatedValue } from '../src/motion/index.ts';
import { nativeCommands, type DrawBridge } from '../src/platform/native-commands.ts';
import { present } from '../src/present.ts';
import { capable, nth } from './support/narrow.ts';

const box = {
  x: 0,
  y: 0,
  w: 40,
  h: 20,
  anchorX: 0.5,
  anchorY: 0.5,
  opacity: 1,
  translateX: 0,
  translateY: 0,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  clip: false,
  cornerRadius: 0,
};
const timing = { type: 'timing', duration: 100, curve: 'linear' } as const;
const binding = { handle: 1, layer: 2, channel: 'translateX', factor: 2 } as const;
function draw(renderer: CommandRenderer, time = 0) {
  const writer = capable(renderer, 'openLayer', 'closeLayer');
  writer.begin(120, 80, time);
  writer.openLayer(2, box);
  writer.rect(0, 0, 40, 20, [1, 0, 0, 1]);
  writer.closeLayer();
}

it('negotiates immediate value commands separately from per-frame value and timeline slots', () => {
  for (const [drawVersion, motionVersion] of [
    [1, 1],
    [2, 0],
    [2, 2],
    [2, 1],
  ]) {
    const submit = vi.fn<DrawBridge['submit']>(),
      animatedValues = vi.fn();
    const writer = nativeCommands({ drawVersion, motionVersion, timelineVersion: 1, submit, animatedValues }, 9);
    if (drawVersion !== 2 || motionVersion !== 1) {
      expect(writer.bind).toBeUndefined();
      expect(writer.animatedValues).toBeUndefined();
      continue;
    }
    const create = { op: 'create', handle: 1, value: 0 } as const;
    present(writer.animatedValues, 'animatedValues')([create]);
    expect(animatedValues).toHaveBeenCalledWith(9, [create]);
    expect(submit).not.toHaveBeenCalled();
    expect(() => present(writer.bind, 'bind')(binding)).toThrow(/outside/);
    draw(writer);
    present(writer.bind, 'bind')(binding);
    writer.end();
    expect(nth(submit.mock.calls, 0).slice(6)).toEqual([2, null, [binding]]);
    draw(writer);
    present(writer.bind, 'bind')(binding);
    const play = { type: 'play', timeline: 3, sequence: 2 } as const;
    present(writer.timeline, 'timeline')(play);
    writer.end();
    expect(nth(submit.mock.calls, 1)[1][0]).toBe(DrawOp.LayerReuse);
    expect(nth(submit.mock.calls, 1).slice(6)).toEqual([2, null, [binding], [play]]);
    draw(writer);
    writer.end();
    expect(submit.mock.calls[2]).toHaveLength(7);
    writer.dispose();
    expect(() => present(writer.animatedValues, 'animatedValues')([create])).toThrow(/destroyed/);
  }
  expect(nativeCommands({ drawVersion: 2, motionVersion: 1, submit: vi.fn() }, 1).bind).toBeUndefined();
});

it('runs mirrored scalar animations and interruptions without another render or frame submission', async () => {
  let now = 0;
  const values = new LayerValuePlayer();
  const host = new LayerTimelinePlayer(values);
  const sender = capable(
    new CommandRenderer((frame) => host.submit(frame), {
      version: 2,
      values: (batch) => values.apply(batch, now),
    }),
    'bind',
  );
  const model = new AnimatedValueSystem(() => now, sender.animatedValues);
  const x = new AnimatedValue(model, 0);
  draw(sender);
  sender.bind(binding);
  sender.end();
  const pending = x.animateTo(100, timing);
  expect(host.running()).toBe(true);
  expect(host.sample((now = 50))?.commands[9]).toBe(100);
  const next = x.animateTo(0, timing);
  expect(host.sample((now = 100))?.commands[9]).toBe(50);
  expect(host.sample((now = 150))?.commands[9]).toBe(0);
  expect(host.running()).toBe(false);
  const reports = values.takeEvents();
  expect(reports.map((e) => e.phase)).toEqual(['started', 'interrupted', 'started', 'completed']);
  for (const event of reports) model.event(event);
  await expect(pending).rejects.toMatchObject({ value: 50 });
  await expect(next).resolves.toMatchObject({ value: 0 });
  expect(values.takeEvents()).toEqual([]);
  host.clear();
});

it('updates nested expressions from native scrolls in the same sample and forgets bindings omitted on reuse', () => {
  const values = new LayerValuePlayer();
  const host = new LayerTimelinePlayer(values);
  const sender = capable(
    new CommandRenderer((frame) => host.submit(frame), {
      version: 2,
      values: (batch) => values.apply(batch, 0),
    }),
    'bind',
  );
  const system = new AnimatedValueSystem(() => 0, sender.animatedValues);
  const y = new AnimatedValue(system, 0);
  const stops = [1, 0];
  const alpha = y.interpolate([0, 100], stops).clamp(0, 1);
  stops[1] = 1;
  draw(sender);
  const link = { layer: 2, channel: 'opacity' as const, handle: alpha.handle, factor: 0.5 };
  sender.bind(link);
  link.factor = 1;
  sender.bind({ scrollRegion: 8, handle: y.handle, offset: 20 });
  sender.end();
  expect(host.sample(0)?.commands[8]).toBeCloseTo(0.4);
  expect(host.sample(1, new Map([[8, 50]]))?.commands[8]).toBe(0.25);
  draw(sender);
  sender.end();
  expect(host.sample(2)?.commands[8]).toBe(1);
});

it('forgets destroyed handles without letting a later value inherit the previous frame', () => {
  const values = new LayerValuePlayer();
  const host = new LayerTimelinePlayer(values);
  const sender = capable(
    new CommandRenderer((frame) => host.submit(frame), {
      version: 2,
      values: (batch) => values.apply(batch, 0),
    }),
    'animatedValues',
    'bind',
  );
  sender.animatedValues([{ op: 'create', handle: 1, value: 10 }]);
  draw(sender);
  sender.bind(binding);
  sender.end();
  expect(host.sample(0)?.commands[9]).toBe(20);
  sender.animatedValues([
    { op: 'destroy', handle: 1 },
    { op: 'create', handle: 1, value: 50 },
  ]);
  expect(host.sample(0)?.commands[9]).toBe(0);
  host.clear();
});

it('preserves the last displayed frame after rejected bindings and requires a full retry', () => {
  const values = new LayerValuePlayer();
  const host = new LayerTimelinePlayer(values);
  const frames: number[] = [];
  const sender = capable(
    new CommandRenderer(
      (frame) => {
        frames.push(nth(frame.commands, 0));
        host.submit(frame);
      },
      { version: 2, values: (batch) => values.apply(batch, 0) },
    ),
    'animatedValues',
    'bind',
  );
  sender.animatedValues([{ op: 'create', handle: 1, value: 10 }]);
  draw(sender);
  sender.bind(binding);
  sender.end();
  draw(sender);
  sender.bind({ ...binding, handle: 99 });
  expect(() => sender.end()).toThrow(/Unknown value binding/);
  expect(host.sample(0)?.commands[9]).toBe(20);
  draw(sender);
  sender.end();
  expect(frames).toEqual([DrawOp.LayerOpen, DrawOp.LayerReuse, DrawOp.LayerOpen]);
  expect(host.sample(0)?.commands[9]).toBe(0);
});

it('reports terminal events without a frame, including stops, snaps and surface teardown', () => {
  const values = new LayerValuePlayer();
  const host = new LayerTimelinePlayer(values);
  const start = { op: 'animate', handle: 1, id: 1, spec: timing, target: 100 } as const;
  values.apply([{ op: 'create', handle: 1, value: 0 }, start], 0);
  values.apply(
    [
      { op: 'stop', handle: 1 },
      { ...start, id: 2 },
    ],
    50,
  );
  values.apply(
    [
      { op: 'snap', handle: 1, value: 10 },
      { ...start, id: 3 },
    ],
    100,
  );
  host.clear();
  const events = values.takeEvents();
  expect(events.map((e) => [e.phase, e.id, e.value])).toEqual([
    ['started', 1, 0],
    ['interrupted', 1, 50],
    ['started', 2, 50],
    ['interrupted', 2, 75],
    ['started', 3, 10],
    ['interrupted', 3, 10],
  ]);
  expect(values.running()).toBe(false);
  expect(() => values.apply([{ op: 'snap', handle: 1, value: 20 }], 100)).toThrow(/Unknown animated value/);
});

it('lets a timeline override just its own channels and restores the live binding on cancellation', () => {
  const values = new LayerValuePlayer();
  const host = new LayerTimelinePlayer(values);
  const sender = capable(
    new CommandRenderer((frame) => host.submit(frame), {
      version: 2,
      timelines: true,
      values: (batch) => values.apply(batch, 0),
    }),
    'animatedValues',
    'bind',
    'timeline',
  );
  sender.animatedValues([{ op: 'create', handle: 1, value: 10 }]);
  draw(sender);
  sender.bind(binding);
  sender.bind({ ...binding, channel: 'translateY' });
  sender.timeline({
    type: 'create',
    timeline: 1,
    sequence: 1,
    description: { type: 'step', tracks: [{ layer: 2, property: 'translateX', from: 0, to: 100, spec: timing }] },
  });
  sender.timeline({ type: 'play', timeline: 1, sequence: 2 });
  sender.end();
  expect([...present(host.sample(50), 'sampled frame').commands.slice(9, 11)]).toEqual([50, 20]);
  values.apply([{ op: 'snap', handle: 1, value: 12 }], 50);
  draw(sender, 0.05);
  sender.bind(binding);
  sender.timeline({ type: 'cancel', timeline: 1, sequence: 3 });
  sender.end();
  expect([...present(host.sample(50), 'sampled frame').commands.slice(9, 11)]).toEqual([24, 0]);
});

it('records value commands only by explicit opt-in and drops both logs and bindings on disposal', () => {
  expect(new RecordingRenderer({ version: 2 }).animatedValues).toBeUndefined();
  const writer = capable(new RecordingRenderer({ version: 2, recordValues: true }), 'animatedValues', 'bind');
  const create = { op: 'create', handle: 1, value: 20 } as const;
  writer.animatedValues([create]);
  draw(writer);
  writer.bind(binding);
  writer.end();
  expect(writer.valueCommands).toEqual([create]);
  expect(writer.frame.bindings).toEqual([binding]);
  writer.dispose();
  expect(writer.frame.bindings).toBeUndefined();
  expect(writer.valueCommands).toEqual([]);
});

it('keeps the same start, interruption velocity and zero-duration completion when commands share a batch', () => {
  const commands = [
    { op: 'create', handle: 1, value: 0 },
    { op: 'animate', handle: 1, id: 1, target: 10, spec: { ...timing, duration: 0 } },
    { op: 'animate', handle: 1, id: 2, target: 110, spec: timing },
    { op: 'animate', handle: 1, id: 3, target: 0, spec: { ...timing, additive: true } },
  ] as const;
  const separate = new LayerValuePlayer();
  const batched = new LayerValuePlayer();
  for (const command of commands) separate.apply([command], 50);
  batched.apply(commands, 50);
  const expected = separate.takeEvents();
  expect(expected[1]).toMatchObject({ id: 1, phase: 'completed', value: 10, velocity: 0 });
  expect(expected[3]).toMatchObject({ id: 2, phase: 'interrupted', value: 10, velocity: 1000 });
  expect(batched.takeEvents()).toEqual(expected);
});

it('carries additive retarget velocity only while the previous animation is active', () => {
  const player = new LayerValuePlayer();
  const start = { op: 'animate', handle: 1, id: 1, spec: timing, target: 100 } as const;
  const reverse = { ...start, id: 2, target: 0, spec: { ...timing, additive: true } };
  player.apply([{ op: 'create', handle: 1, value: 0 }, start], 0);
  player.apply([reverse], 50);
  expect(player.takeEvents().slice(-2)).toMatchObject([
    { id: 1, phase: 'interrupted', value: 50, velocity: 1000 },
    { id: 2, phase: 'started', value: 50, velocity: 1000 },
  ]);
  player.apply([{ ...reverse, id: 3, target: 50 }], 210);
  expect(player.takeEvents()).toMatchObject([
    { id: 2, phase: 'completed', value: 0, velocity: 0 },
    { id: 3, phase: 'started', value: 0, velocity: 0 },
  ]);
});
