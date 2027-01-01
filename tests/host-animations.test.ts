import { it, expect, vi } from 'vitest';
import {
  RecordingRenderer,
  LayerTimelinePlayer,
  LayerValuePlayer,
  DrawOp,
  DRAW_COMMAND_STRIDE as stride,
  type LayerAnimation,
} from '../src/core.ts';
import { nativeCommands } from '../src/platform/native-commands.ts';
import { present } from '../src/present.ts';
import { capable, nth } from './support/narrow.ts';

const box = {
  x: 0,
  y: 0,
  w: 60,
  h: 20,
  anchorX: 0.5,
  anchorY: 0.5,
  opacity: 1,
  translateX: 100,
  translateY: 0,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  cornerRadius: 0,
  clip: false,
};
const spec = { type: 'timing', duration: 100, curve: 'linear' } as const;
const slide: LayerAnimation = { layer: 1, property: 'translateX', id: 1, from: 0, target: 100, spec };
const options = { version: 2, motion: true } as const;

function setup() {
  const writer = capable(new RecordingRenderer(options), 'openLayer', 'patch', 'closeLayer', 'animate');
  const host = new LayerTimelinePlayer();
  function submit(ms: number, changes: LayerAnimation[] = [], shown = true) {
    writer.begin(160, 80, ms / 1000);
    if (shown) {
      writer.openLayer(1, box);
      writer.patch('background');
      writer.rect(0, 0, 60, 20, [0, 0, 1, 1], 8);
      writer.patch('fill', 0);
      writer.rect(0, 0, 60, 20, [1, 1, 1, 1], 8);
      writer.closeLayer();
    }
    for (const change of changes) writer.animate(change);
    writer.end();
    host.submit(writer.frame);
    return writer.frame;
  }
  return { writer, host, submit };
}

it('negotiates motion independently, preserving legacy arity and the other slots', () => {
  for (const [drawVersion, motionVersion] of [
    [1, 1],
    [2, 0],
    [2, 2],
    [2, 1],
  ]) {
    const submit = vi.fn();
    const writer = nativeCommands(
      { drawVersion, motionVersion, submit, timelineVersion: 1, animatedValues: vi.fn() },
      1,
    );
    writer.begin(160, 80, 0);
    writer.end();
    expect(submit.mock.calls[0]).toHaveLength(drawVersion === 2 ? 7 : 6);
    if (drawVersion !== 2 || motionVersion !== 1) {
      expect(writer.animate).toBeUndefined();
      expect(writer.patch).toBeUndefined();
      continue;
    }
    expect(() => present(writer.animate, 'animate')(slide)).toThrow(/outside/);
    writer.begin(160, 80, 1);
    present(writer.animate, 'animate')(slide);
    writer.end();
    expect(nth(submit.mock.calls, 1).slice(6)).toEqual([2, [slide]]);
    writer.begin(160, 80, 2);
    present(writer.animate, 'animate')(slide);
    const link = { layer: 1, handle: 3, channel: 'opacity', factor: 1 } as const;
    const play = { timeline: 1, sequence: 2, type: 'play' } as const;
    present(writer.bind, 'bind')(link);
    present(writer.timeline, 'timeline')(play);
    writer.end();
    expect(nth(submit.mock.calls, 2).slice(6)).toEqual([2, [slide], [link], [play]]);
  }
  expect(new RecordingRenderer({ version: 2 }).animate).toBeUndefined();
  // A consumer that only moves layers leaves changes inside them to the painter.
  const layers = new RecordingRenderer({ version: 2, motion: 'layers' });
  expect(layers.animate).toBeDefined();
  expect(layers.patch).toBeUndefined();
  expect(new RecordingRenderer({ motion: true }).animate).toBeUndefined();
});

it('samples retained changes and additive reversals without restarting on unrelated submissions', () => {
  const { host, submit } = setup();
  submit(0, [slide]);
  expect(host.running()).toBe(true);
  expect(present(host.sample(25), 'sampled frame').commands[9]).toBe(25);
  const repeat = submit(40);
  expect(repeat.commands[0]).toBe(DrawOp.LayerReuse);
  expect(repeat.animations).toBeUndefined();
  submit(50, [{ ...slide, from: 100, target: 0, id: 2, spec: { ...spec, additive: true } }]);
  expect(present(host.sample(50), 'sampled frame').commands[9]).toBe(50);
  expect(host.takeAnimationEvents()).toMatchObject([
    { id: 1, phase: 'started' },
    { id: 1, phase: 'interrupted', value: 50, velocity: 1000 },
    { id: 2, phase: 'started', value: 50, velocity: 1000 },
  ]);
  expect(present(host.sample(150), 'sampled frame').commands[9]).toBe(0);
  expect(present(host.sample(200), 'sampled frame').commands[9]).toBe(0);
  expect(host.running()).toBe(false);
  expect(host.takeAnimationEvents()).toMatchObject([{ id: 2, phase: 'completed', value: 0 }]);
  expect(host.takeAnimationEvents()).toEqual([]);
});

it('patches local color, radius and disappearing content even inside a reused layer', () => {
  const { host, submit } = setup();
  const frame = submit(0, [
    { ...slide, property: 'background', from: [1, 0, 0, 1], target: [0, 0, 1, 1] },
    { ...slide, id: 2, property: 'cornerRadius', target: 8 },
    { ...slide, id: 3, property: 'fill', from: 1, target: 0 },
  ]);
  expect(frame.commands[stride + 22]).toBe(16);
  submit(20);
  const middle = present(host.sample(50), 'sampled frame');
  expect(middle.animations).toBeUndefined();
  expect([...middle.commands.slice(stride + 5, stride + 9)]).toEqual([0.5, 0, 0.5, 1]);
  expect(middle.commands[stride + 9]).toBe(4);
  expect(middle.commands[2 * stride + 3]).toBe(30);
  expect(present(host.sample(100), 'sampled frame').commands[2 * stride + 3]).toBe(0);
  expect(frame.commands[2 * stride + 3]).toBe(60);
});

it('snaps, missing layers and teardown each interrupt exactly once; a rejected frame does not', () => {
  const { host, submit, writer } = setup();
  const initial = submit(0, [slide]);
  expect(() => host.submit({ ...initial, time: 0.02, animations: [{ ...slide, layer: 999 }] })).toThrow();
  expect(present(host.sample(25), 'sampled frame').commands[9]).toBe(25);
  host.submit({ ...initial, time: 0.03, animations: [{ layer: 1, property: 'translateX', target: 100 }] });
  expect(present(host.sample(30), 'sampled frame').commands[9]).toBe(100);
  submit(40, [{ ...slide, id: 2 }]);
  submit(50, [], false);
  expect(host.running()).toBe(false);
  submit(60, [{ ...slide, id: 3 }]);
  host.clear();
  host.clear();
  expect(host.takeAnimationEvents().map((e) => [e.id, e.phase])).toEqual([
    [1, 'started'],
    [1, 'interrupted'],
    [2, 'started'],
    [2, 'interrupted'],
    [3, 'started'],
    [3, 'interrupted'],
  ]);
  writer.dispose();
  expect(writer.frame.animations).toBeUndefined();
});

it('gives a timeline precedence over a binding and the binding precedence over a transaction', () => {
  const values = new LayerValuePlayer();
  const host = new LayerTimelinePlayer(values);
  const { submit } = setup();
  const frame = submit(0, [slide]);
  values.apply([{ op: 'create', handle: 1, value: 70 }], 0);
  const bindings = [{ layer: 1, handle: 1, channel: 'translateX', factor: 1 }] as const;
  host.submit({
    ...frame,
    bindings,
    timelines: [
      {
        type: 'create',
        timeline: 1,
        sequence: 1,
        description: { type: 'step', tracks: [{ layer: 1, property: 'translateX', from: 5, to: 50, spec }] },
      },
    ],
  });
  expect(present(host.sample(10), 'sampled frame').commands[9]).toBe(5);
  host.submit({
    ...frame,
    time: 0.02,
    animations: undefined,
    bindings,
    timelines: [{ type: 'cancel', timeline: 1, sequence: 2 }],
  });
  expect(present(host.sample(20), 'sampled frame').commands[9]).toBe(70);
  host.submit({ ...frame, time: 0.03, animations: undefined });
  expect(present(host.sample(30), 'sampled frame').commands[9]).toBe(30);
});

it('keeps nested patches local, scales the secondary image and clips ring progress at zero', () => {
  const { host, writer } = setup();
  writer.begin(80, 80, 0);
  writer.openLayer(1, box);
  writer.patch('focusRing', 3);
  writer.ring(-3, -3, 66, 26, [0, 1, 0, 1], 11, 2);
  writer.patch('mix', 0);
  writer.image({ handle: 1, bytes: 4, width: 1, height: 1 }, 0, 0, 60, 20, [0, 0, 1, 1], [1, 1, 1, 1]);
  writer.openLayer(2, box);
  writer.patch('progressBar', 0.25);
  writer.rect(0, 0, 60, 20, [1, 1, 0, 1], 0);
  writer.patch('progressRing', 0);
  writer.line(5, 6, 4, 0, 2, [1, 1, 1, 1]);
  writer.closeLayer();
  writer.closeLayer();
  writer.animate({ ...slide, property: 'mix', from: 1, target: 0 });
  writer.animate({ ...slide, property: 'cornerRadius', id: 2, target: 8 });
  writer.animate({ ...slide, property: 'tint', id: 3, from: [1, 0, 0, 1], target: [0, 0, 1, 1] });
  writer.end();
  host.submit(writer.frame);
  const cmds = present(host.sample(50), 'sampled frame').commands;
  expect(cmds[stride + 9]).toBe(7);
  expect([...cmds.slice(2 * stride + 5, 2 * stride + 9)]).toEqual([0.25, 0, 0.25, 0.5]);
  expect(cmds[2 * stride + 14]).toBe(4);
  expect(cmds[4 * stride + 3]).toBe(15);
  expect(cmds[4 * stride + 9]).toBe(0);
  expect(cmds[5 * stride + 8]).toBe(0);
});

it('rejects malformed and duplicate changes without interrupting the accepted clock', () => {
  const { host, submit } = setup();
  const frame = submit(0, [slide]);
  const invalid = frame.commands.slice();
  invalid[stride + 22] = 10 * 8;
  expect(() => host.submit({ ...frame, commands: invalid })).toThrow(/patch/);
  expect(() => host.submit({ ...frame, animations: [slide, slide] })).toThrow(/target/);
  expect(() => host.submit({ ...frame, animations: [{ ...slide, target: [1, 1, 1, 1] }] })).toThrow(/value/);
  expect(present(host.sample(75), 'sampled frame').commands[9]).toBe(75);
  expect(host.takeAnimationEvents().map((e) => e.phase)).toEqual(['started']);
});

it('consumes movement as a delta and supports independent transform overrides', () => {
  const { host, submit } = setup();
  const base = { translateX: 20, translateY: 4, scaleX: 1, scaleY: 1, rotation: 0 };
  submit(0, [
    { ...slide, property: 'moveX', from: 40, target: 0 },
    {
      ...slide,
      id: 2,
      property: 'transform',
      from: base,
      target: { ...base, translateX: 50, translateY: 8, rotation: 1 },
    },
    { ...slide, id: 3 },
  ]);
  submit(50, [{ ...slide, property: 'moveX', id: 4, from: 10, target: 0 }]);
  const frame = present(host.sample(50), 'sampled frame');
  expect(frame.commands[2]).toBe(30);
  expect(frame.commands[9]).toBe(50);
  expect(frame.commands[10]).toBe(6);
  expect(frame.commands[13]).toBe(0.5);
});

it('uses the timeline radius for tagged content and its clip until cancellation restores the transaction', () => {
  const host = new LayerTimelinePlayer();
  const { submit } = setup();
  const frame = submit(0, [{ ...slide, property: 'cornerRadius', target: 8 }]);
  host.submit({
    ...frame,
    timelines: [
      {
        type: 'create',
        timeline: 1,
        sequence: 1,
        description: { type: 'step', tracks: [{ layer: 1, property: 'cornerRadius', from: 8, to: 4, spec }] },
      },
      { type: 'play', timeline: 1, sequence: 2 },
    ],
  });
  const sample = (time: number) => {
    const { commands } = present(host.sample(time), 'sampled frame');
    return [commands[14], commands[stride + 9], commands[2 * stride + 9]];
  };
  expect(sample(25)).toEqual([7, 7, 7]);
  const repeat = submit(50);
  expect(repeat.commands[0]).toBe(DrawOp.LayerReuse);
  host.submit({ ...repeat, timelines: [{ type: 'cancel', timeline: 1, sequence: 3 }] });
  expect(sample(50)).toEqual([4, 4, 4]);
});

it('translates only a progress ring center while moving both endpoints of other lines', () => {
  const { host, writer } = setup();
  writer.begin(80, 80, 0);
  writer.openLayer(1, box);
  const start = writer.recording.position;
  writer.patch('progressRing', 0.5);
  writer.line(10, 20, 5, 0, 2, [1, 1, 1, 1]);
  writer.patch('color');
  writer.line(10, 20, 5, 0, 2, [1, 1, 1, 1]);
  const end = writer.recording.position;
  writer.closeLayer();
  writer.end();
  host.submit(writer.frame);
  writer.begin(80, 80, 0.01);
  writer.openLayer(1, box);
  expect(writer.recording.replayMoved(start, end, 3, 4)).toBe(true);
  writer.closeLayer();
  writer.end();
  const { commands } = writer.frame;
  expect([...commands.slice(stride + 1, stride + 5)]).toEqual([13, 24, 5, 0]);
  expect([...commands.slice(2 * stride + 1, 2 * stride + 5)]).toEqual([13, 24, 8, 4]);
  host.submit(writer.frame);
  const rendered = present(host.sample(10), 'sampled frame').commands;
  expect([...rendered.slice(stride + 1, stride + 3)]).toEqual([13, 19]);
});

it('rejects orphaned patches before copying any part of a mixed range or registering nested layers', () => {
  const { host, writer } = setup();
  const recording = writer.recording;
  writer.begin(80, 80, 0);
  writer.openLayer(1, box);
  const start = recording.position;
  writer.openLayer(2, box);
  writer.patch('fill', 0.5);
  writer.rect(0, 0, 60, 20, [1, 0, 0, 1]);
  writer.closeLayer();
  const sibling = recording.position;
  writer.patch('fill', 0.25);
  writer.rect(0, 0, 60, 20, [0, 0, 1, 1]);
  const end = recording.position;
  writer.closeLayer();
  const complete = recording.position;
  writer.end();
  host.submit(writer.frame);

  writer.begin(80, 80, 0.01);
  expect(recording.replay(sibling, end)).toBe(false);
  expect(recording.replayMoved(sibling, end, 3, 4)).toBe(false);
  // The child contains a valid patch, but cannot enclose its following sibling.
  expect(recording.replay(start, end)).toBe(false);
  expect(recording.position).toBe(0);
  expect(writer.submittedQuads).toBe(0);
  expect(recording.replay(0, complete)).toBe(true);
  writer.end();
  expect(writer.frame.commands[0]).toBe(DrawOp.LayerReuse);
  host.submit(writer.frame);
  expect(present(host.sample(10), 'sampled frame').commands[4 * stride + 3]).toBe(15);

  writer.begin(80, 80, 0.02);
  writer.openLayer(1, box);
  expect(recording.replay(start, end)).toBe(true);
  // A copied close cannot consume the destination's own enclosing layer.
  expect(recording.replay(end, complete)).toBe(false);
  writer.closeLayer();
  writer.end();
  host.submit(writer.frame);
  expect(present(host.sample(20), 'sampled frame').commands[2 * stride + 3]).toBe(30);
});
