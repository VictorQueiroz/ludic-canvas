import { expect, it, vi } from 'vitest';
import {
  CommandRenderer,
  DRAW_COMMAND_STRIDE as stride,
  DrawOp,
  LayerTimelinePlayer,
  RecordingRenderer,
  type DrawFrame,
  type LayerProperties,
} from '../src/core.ts';
import type { TimelineCommand, TimelineTrack } from '../src/motion/index.ts';
import { nativeCommands } from '../src/platform/native-commands.ts';
import { present } from '../src/present.ts';
import { capable, nth } from './support/narrow.ts';

const options = { version: 2, timelines: true } as const;
const box: LayerProperties = {
  x: 2,
  y: 5,
  w: 20,
  h: 10,
  anchorX: 0.5,
  anchorY: 0.5,
  opacity: 0.8,
  translateX: 1,
  translateY: 2,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  cornerRadius: 0,
  clip: false,
};
const spec = { type: 'timing', duration: 100, curve: 'linear' } as const;
const play = { timeline: 3, sequence: 2, type: 'play' } as const;
function create(
  tracks: TimelineTrack[] = [{ layer: 2, property: 'translateX', from: 0, to: 20, units: { length: 2 }, spec }],
) {
  return { timeline: 3, sequence: 1, type: 'create', description: { type: 'step', tracks } } satisfies TimelineCommand;
}
function scene(renderer: CommandRenderer, time: number, ...commands: TimelineCommand[]) {
  const writer = capable(renderer, 'openLayer', 'closeLayer', 'timeline');
  writer.begin(120, 80, time);
  writer.openLayer(1, box);
  writer.openLayer(2, box);
  writer.rect(0, 0, 20, 10, [1, 0, 0, 1]);
  writer.closeLayer();
  writer.closeLayer();
  for (const command of commands) writer.timeline(command);
  writer.end();
}

it('negotiates all three bridge versions and leaves legacy arity alone', () => {
  for (const [drawVersion, motionVersion, timelineVersion] of [
    [1, 1, 1],
    [2, 1, 0],
    [2, 2, 1],
    [2, 1, 2],
    [2, 1, 1],
  ]) {
    const submit = vi.fn();
    const writer = nativeCommands({ drawVersion, motionVersion, timelineVersion, submit }, 9);
    writer.begin(10, 10, 0);
    writer.end();
    expect(submit.mock.calls[0]).toHaveLength(drawVersion === 2 ? 7 : 6);
    if (drawVersion === 2 && motionVersion === 1 && timelineVersion === 1) {
      scene(writer, 1, create(), play);
      expect(nth(submit.mock.calls, 1).slice(6)).toEqual([2, null, null, [create(), play]]);
      scene(writer, 2);
      expect(submit.mock.calls[2]).toHaveLength(7);
    } else expect(writer.timeline).toBeUndefined();
    writer.dispose();
  }
  expect(new RecordingRenderer({ timelines: true }).timeline).toBeUndefined();
});

it('applies create and controls once, independently of redraw and retained layer reuse', () => {
  const player = new LayerTimelinePlayer();
  const writer = capable(new RecordingRenderer(options), 'timeline');
  expect(() => writer.timeline(play)).toThrow(/outside a frame/);
  const command = create();
  scene(writer, 2, command, play);
  nth(command.description.tracks, 0).to = 0;
  player.submit(writer.frame);
  expect(player.running()).toBe(true);
  const first = present(player.sample(2050), 'sampled frame');
  expect(first.commands[stride + 9]).toBe(20);
  expect(first.timelines).toBeUndefined();
  expect(writer.frame.commands[stride + 9]).toBe(1);
  first.commands.fill(0);
  scene(writer, 2.06, { ...play, type: 'pause', sequence: 3 });
  expect(writer.frame.commands[0]).toBe(DrawOp.LayerReuse);
  player.submit(writer.frame);
  expect(present(player.sample(2200), 'sampled frame').commands[stride + 9]).toBe(24);
  expect(player.running()).toBe(false);
  scene(writer, 2.3, { ...play, type: 'reverse', sequence: 4 });
  player.submit(writer.frame);
  expect(present(player.sample(2361), 'sampled frame').commands[stride + 9]).toBe(0);
  expect(player.takeEvents()).toEqual([{ timeline: 3, sequence: 4, phase: 'finished', time: 0 }]);
  expect(player.takeEvents()).toEqual([]);
  scene(writer, 2.4, { ...play, type: 'cancel', sequence: 5 });
  player.submit(writer.frame);
  expect(present(player.sample(2400), 'sampled frame').commands[stride + 9]).toBe(1);
  expect(player.takeEvents()).toEqual([{ timeline: 3, sequence: 5, phase: 'cancelled', time: 0 }]);
  player.clear();
  expect(player.sample(2500)).toBeUndefined();
  writer.dispose();
  expect(writer.frame.timelines).toBeUndefined();
});

it('uses layer-local opacity, transforms, radii and background without changing the parent', () => {
  const player = new LayerTimelinePlayer();
  const writer = new CommandRenderer((frame) => player.submit(frame), options);
  const from = { translateX: 0, translateY: 0, scaleX: 1, scaleY: 1, rotation: 0 };
  const to = { translateX: 12, translateY: 10, scaleX: 2, scaleY: 3, rotation: 1 };
  scene(
    writer,
    0,
    create([
      { layer: 2, property: 'transform', from, to, spec, units: { length: 2 } },
      { layer: 2, property: 'translateX', from: 0, to: 8, spec },
      { layer: 2, property: 'opacity', from: 0, to: 1, spec, units: { alpha: 0.5 } },
      { layer: 2, property: 'cornerRadius', from: 0, to: 4, spec, units: { length: 2 } },
      { layer: 2, property: 'background', from: [1, 0, 0, 1], to: [0, 0, 1, 1], spec },
    ]),
    play,
  );
  const { commands } = present(player.sample(50), 'sampled frame');
  expect(commands[8]).toBeCloseTo(0.8);
  expect([...commands.slice(stride + 8, stride + 15)]).toEqual([0.25, 4, 10, 1.5, 2, 0.5, 4]);
  expect([...commands.slice(2 * stride + 5, 2 * stride + 9)]).toEqual([0.5, 0, 0.5, 1]);
  player.clear();
  expect(player.running()).toBe(false);
  expect(player.takeEvents()).toMatchObject([{ phase: 'cancelled', timeline: 3 }]);
});

it('rejects bad frames before applying commands and recovers with a complete retry', () => {
  const player = new LayerTimelinePlayer();
  let reject = true;
  let retry: DrawFrame | undefined;
  const writer = new CommandRenderer((frame) => {
    if (reject) player.submit({ ...frame, commands: frame.commands.subarray(1) });
    else {
      retry = frame;
      player.submit(frame);
    }
  }, options);
  expect(() => scene(writer, 0, create(), play)).toThrow();
  expect(player.running()).toBe(false);
  reject = false;
  scene(writer, 1, create(), play);
  expect(present(retry, 'retry').commands[0]).toBe(DrawOp.LayerOpen);
  expect(present(retry, 'retry').timelines).toHaveLength(2);
  expect(present(player.sample(1100), 'sampled frame').commands[stride + 9]).toBe(40);
  expect(player.takeEvents()).toMatchObject([{ phase: 'finished', timeline: 3 }]);
});

it('does not change an active clock or model when a sidecar is rejected', () => {
  const player = new LayerTimelinePlayer();
  const writer = new CommandRenderer((frame) => player.submit(frame), options);
  scene(writer, 0, create(), play);
  const bad = create();
  nth(bad.description.tracks, 0).to = [1, 0, 0, 1];
  expect(() => scene(writer, 0.01, { ...play, type: 'cancel' }, bad)).toThrow(/channel value/);
  expect(present(player.sample(50), 'sampled frame').commands[stride + 9]).toBe(20);
  expect(player.takeEvents()).toEqual([]);
  scene(
    writer,
    0.06,
    { ...play, type: 'seek', time: 20, sequence: 3 },
    { ...play, type: 'speed', speed: 2, sequence: 4 },
  );
  expect(present(player.sample(80), 'sampled frame').commands[stride + 9]).toBe(24);
  expect(present(player.sample(100), 'sampled frame').commands[stride + 9]).toBe(40);
  expect(player.takeEvents()).toEqual([{ phase: 'finished', time: 100, timeline: 3, sequence: 4 }]);
});

it('keeps surface clocks and submitted descriptions independent', () => {
  const first = new LayerTimelinePlayer();
  const second = new LayerTimelinePlayer();
  const writer = new RecordingRenderer(options);
  scene(writer, 0, create(), play);
  first.submit(writer.frame);
  const command = nth(present(writer.frame.timelines, 'timelines'), 0);
  if (command.type === 'create' && command.description.type === 'step') nth(command.description.tracks, 0).to = 2;
  second.submit(writer.frame);
  expect(present(first.sample(50), 'sampled frame').commands[stride + 9]).toBe(20);
  expect(present(second.sample(50), 'sampled frame').commands[stride + 9]).toBe(2);
  first.clear();
  expect(second.running()).toBe(true);
  expect(second.takeEvents()).toEqual([]);
});

it('never treats a child or inset rectangle as the layer background', () => {
  const player = new LayerTimelinePlayer();
  const writer = capable(
    new CommandRenderer((frame) => player.submit(frame), options),
    'openLayer',
    'closeLayer',
    'timeline',
  );
  writer.begin(30, 30, 0);
  writer.openLayer(1, box);
  writer.openLayer(2, box);
  writer.rect(1, 1, 10, 5, [1, 0, 0, 1]);
  writer.closeLayer();
  writer.closeLayer();
  writer.timeline(
    create([1, 2].map((layer) => ({ layer, property: 'background', from: [0, 1, 0, 1], to: [0, 0, 1, 1], spec }))),
  );
  writer.end();
  expect([...present(player.sample(0), 'sampled frame').commands.slice(2 * stride + 5, 2 * stride + 9)]).toEqual([
    1, 0, 0, 1,
  ]);
});
