import { test } from 'vitest';
import assert from 'node:assert/strict';
import timelines from '../fixtures/motion/timelines.json' with { type: 'json' };
import { activeDuration, sampleVector } from '../../src/motion/sample.ts';
import type { AnimationSpec, MotionValue } from '../../src/motion/spec.ts';
import {
  resolveTimeline,
  sampleTimeline,
  Timelines,
  type TimelineDescription,
  type TimelineProperty,
} from '../../src/motion/timeline.ts';
import { toVector } from '../../src/motion/values.ts';

const close = (actual: number, expected: number, message: string, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual}, not ${expected}`);
const values = (description: TimelineDescription, time: number) => {
  const presented = new Map<string, number[]>();
  sampleTimeline(resolveTimeline(description), time, undefined as never, (layer, property, value) =>
    presented.set(`${layer}:${property}`, toVector(value)),
  );
  return presented;
};
const fade = (layer: number, spec: AnimationSpec, from = 0, to = 1): TimelineDescription => ({
  type: 'step',
  tracks: [{ layer, property: 'opacity', from, to, spec }],
});
const linear = (duration: number): AnimationSpec => ({ type: 'timing', duration, curve: 'linear' });

test('the resolver reproduces the shared timelines', () => {
  for (const timeline of timelines as unknown as {
    name: string;
    description: TimelineDescription;
    expect: {
      duration: number | null;
      labels: Record<string, { start: number | null; end: number | null }>;
      tracks: { start: number | null; duration: number | null }[];
      samples: { time: number; values: { layer: number; property: TimelineProperty; value: MotionValue }[] }[];
    };
  }[]) {
    const resolved = resolveTimeline(timeline.description);
    const finite = (value: number | null) => value ?? Infinity;
    close(resolved.duration, finite(timeline.expect.duration), `${timeline.name}: duration`, 1e-4);
    resolved.tracks.forEach((track, i) => {
      close(track.start, finite(timeline.expect.tracks[i]!.start), `${timeline.name}: track ${i} start`, 1e-4);
      close(track.duration, finite(timeline.expect.tracks[i]!.duration), `${timeline.name}: track ${i}`, 1e-4);
    });
    for (const [name, label] of Object.entries(timeline.expect.labels))
      close(resolved.labels.get(name)!.start, finite(label.start), `${timeline.name}: label ${name}`, 1e-4);
    for (const { time, values: expected } of timeline.expect.samples) {
      const presented = values(timeline.description, time);
      for (const { layer, property, value } of expected) {
        const actual = presented.get(`${layer}:${property}`)!;
        toVector(value).forEach((component, i) =>
          close(actual[i]!, component, `${timeline.name} at ${time} ms: ${layer} ${property}[${i}]`, 1e-4),
        );
      }
    }
  }
});

test('a sequence places each step after the previous one, and a spring step ends when it settles', () => {
  const spring: AnimationSpec = { type: 'spring', response: 400, dampingFraction: 0.6 };
  const description: TimelineDescription = {
    type: 'sequence',
    children: [fade(1, linear(100)), fade(2, spring), fade(3, linear(50), 1, 0)],
  };
  const resolved = resolveTimeline(description);
  const settles = activeDuration(spring, [0], [1], undefined, { thresholds: [0.001] });
  assert.ok(settles > 400 && Number.isFinite(settles), 'The underdamped spring settles after some oscillations');
  assert.deepEqual(
    resolved.tracks.map((track) => track.start),
    [0, 100, 100 + settles],
  );
  close(resolved.duration, 100 + settles + 50, 'The timeline ends with its last step');
  // Where the spring's step ends, it shows its target exactly, and the next step begins.
  assert.equal(values(description, 100 + settles).get('2:opacity')![0], 1);
  assert.ok(sampleVector(spring, [0], [1], settles - 1, undefined, { thresholds: [0.001] }).settled === false);
});

test('parallel groups, staggers, offsets and labels place steps on one clock', () => {
  const resolved = resolveTimeline({
    type: 'parallel',
    children: [
      { ...fade(1, linear(300)), label: 'backdrop' },
      { ...fade(2, linear(100)), at: { offset: 50 } },
      {
        type: 'stagger',
        interval: 30,
        at: { label: 'backdrop', edge: 'end', offset: -100 },
        label: 'rows',
        children: [fade(3, linear(60)), fade(4, linear(60)), fade(5, linear(60))],
      },
      { ...fade(6, linear(10)), at: { edge: 'start', offset: 5 } },
    ],
  });
  assert.deepEqual(
    resolved.tracks.map((track) => track.start),
    [0, 50, 200, 230, 260, 205],
  );
  assert.deepEqual(resolved.labels.get('rows'), { start: 200, end: 320 });
  assert.equal(resolved.duration, 320);
  assert.throws(() => resolveTimeline({ ...fade(1, linear(10)), at: { label: 'later' } }), /Unknown timeline label/);
});

test('a timeline plays, pauses, seeks to a time or label, reverses and finishes', () => {
  const store = new Timelines();
  const description: TimelineDescription = {
    type: 'sequence',
    children: [fade(1, linear(200)), { ...fade(2, linear(100)), label: 'second' }],
  };
  store.apply([{ timeline: 1, sequence: 1, type: 'create', description }], 1000);
  assert.equal(store.presented(1, 'opacity'), 0, 'A new timeline rests at its start');
  assert.equal(store.running(), false);
  store.apply([{ timeline: 1, sequence: 2, type: 'play' }], 1000);
  store.sample(1100);
  assert.equal(store.presented(1, 'opacity'), 0.5);
  store.apply([{ timeline: 1, sequence: 3, type: 'pause' }], 1100);
  store.sample(5000);
  assert.equal(store.time(1, 5000), 100, 'A paused timeline holds its time');
  store.apply([{ timeline: 1, sequence: 4, type: 'seek', label: 'second' }], 5000);
  assert.deepEqual([store.presented(1, 'opacity'), store.presented(2, 'opacity')], [1, 0]);
  store.apply([{ timeline: 1, sequence: 5, type: 'seek', time: 250 }], 5000);
  assert.equal(store.presented(2, 'opacity'), 0.5, 'Seeking a paused timeline shows that moment');
  store.apply(
    [
      { timeline: 1, sequence: 6, type: 'speed', speed: 2 },
      { timeline: 1, sequence: 7, type: 'play' },
    ],
    5000,
  );
  store.sample(5025);
  assert.equal(store.time(1, 5025), 300);
  assert.deepEqual(store.takeEvents(), [{ phase: 'finished', timeline: 1, sequence: 7, time: 300 }]);
  assert.equal(store.running(), false, 'A finished timeline holds its end');
  assert.equal(store.presented(2, 'opacity'), 1);
  // Reversed, it plays back to its start: the same curves, backwards in time.
  store.apply([{ timeline: 1, sequence: 8, type: 'reverse' }], 6000);
  store.sample(6050);
  assert.equal(store.time(1, 6050), 200);
  assert.equal(store.presented(2, 'opacity'), 0);
  store.sample(6150);
  assert.deepEqual(store.takeEvents(), [{ phase: 'finished', timeline: 1, sequence: 8, time: 0 }]);
  assert.equal(store.presented(1, 'opacity'), 0);
  store.apply([{ timeline: 1, sequence: 9, type: 'cancel' }], 6200);
  assert.equal(store.presented(1, 'opacity'), undefined, 'A cancelled timeline presents nothing');
  assert.deepEqual(store.takeEvents(), [{ phase: 'cancelled', timeline: 1, sequence: 9, time: 0 }]);
});

test('pausing at either endpoint reports the running sequence exactly once before it stops sampling', () => {
  const store = new Timelines();
  store.apply(
    [
      { timeline: 1, sequence: 1, type: 'create', description: fade(1, linear(100)) },
      { timeline: 1, sequence: 2, type: 'play' },
    ],
    0,
  );
  store.apply([{ timeline: 1, sequence: 3, type: 'pause' }], 100);
  store.apply([{ timeline: 1, sequence: 4, type: 'pause' }], 130);
  store.sample(150);
  assert.deepEqual(store.takeEvents(), [{ phase: 'finished', timeline: 1, sequence: 2, time: 100 }]);
  store.apply([{ timeline: 1, sequence: 5, type: 'reverse' }], 200);
  store.apply([{ timeline: 1, sequence: 6, type: 'pause' }], 320);
  store.sample(350);
  assert.deepEqual(store.takeEvents(), [{ phase: 'finished', timeline: 1, sequence: 5, time: 0 }]);
});

test('a reversed spring plays its curve backwards in time', () => {
  const store = new Timelines();
  const spring: AnimationSpec = { type: 'spring', response: 300, dampingFraction: 0.5 };
  const description = fade(1, spring);
  const duration = resolveTimeline(description).duration;
  store.apply(
    [
      { timeline: 1, sequence: 1, type: 'create', description },
      { timeline: 1, sequence: 2, type: 'seek', time: duration },
      { timeline: 1, sequence: 3, type: 'reverse' },
    ],
    0,
  );
  for (const elapsed of [10, 90, 200]) {
    store.sample(elapsed);
    const forward = sampleVector(spring, [0], [1], duration - elapsed).value[0]!;
    close(store.presented(1, 'opacity') as number, forward, `${elapsed} ms into the reverse`);
  }
});

test('clearing a running clock reports its last sampled position', () => {
  const store = new Timelines();
  store.apply(
    [
      { timeline: 1, sequence: 1, type: 'create', description: fade(1, linear(1000)) },
      { timeline: 1, sequence: 2, type: 'play' },
    ],
    0,
  );
  store.sample(500);
  store.clear();
  assert.deepEqual(store.takeEvents(), [{ phase: 'cancelled', timeline: 1, sequence: 2, time: 500 }]);
});

test('a fractional offset does not lose the last step at the timeline end', () => {
  const track = { ...fade(1, { type: 'timing', duration: 1000, curve: { steps: 1 } }), at: { offset: 24.1 } };
  const end = resolveTimeline(track).duration;
  assert.deepEqual(values(track, end - 0.001).get('1:opacity'), [0]);
  assert.deepEqual(values(track, end).get('1:opacity'), [1]);
});

test('seeks across repeat boundaries on the timeline clock before subtracting the offset', () => {
  const offset = 141.7;
  const track = {
    ...fade(1, { type: 'timing', duration: 1000, curve: 'linear', speed: 2.7, repeat: 1 }),
    at: { offset },
  };
  const boundary = offset + 1000 / 2.7;
  assert.ok(values(track, boundary - 1e-9).get('1:opacity')![0]! > 0.99);
  assert.deepEqual(values(track, boundary).get('1:opacity'), [0]);
});

test('a paused seek uses the original clock at internal step boundaries', () => {
  const description = {
    ...fade(1, { type: 'timing', duration: 1000, curve: { steps: 2 } }),
    at: { offset: 12.3 },
  };
  const store = new Timelines();
  store.apply([{ type: 'create', timeline: 1, sequence: 1, description }], 0);
  const edge = 512.3;
  let sequence = 1;
  for (const [time, expected] of [
    [edge - 1e-12, 0],
    [edge, 0.5],
    [edge + 1e-12, 0.5],
  ] as const) {
    store.apply([{ type: 'seek', timeline: 1, sequence: ++sequence, time }], 0);
    store.sample(3000);
    assert.equal(store.presented(1, 'opacity'), expected);
  }
});

test('forward and reversed step boundaries respect speed, delay and jump-start', () => {
  const offset = 12.3,
    delay = 21.8,
    speed = 2.7;
  const track = {
    ...fade(1, {
      type: 'timing',
      duration: 1000,
      curve: { steps: 4, jump: 'start' },
      delay,
      speed,
      repeat: 1,
      autoreverse: true,
    }),
    at: { offset },
  };
  for (const reversed of [false, true]) {
    const edge = offset + (delay + (reversed ? 1750 : 250) / speed);
    assert.deepEqual(values(track, edge - 1e-9).get('1:opacity'), [reversed ? 0.5 : 0.25]);
    assert.deepEqual(values(track, edge).get('1:opacity'), [0.5]);
    assert.deepEqual(values(track, edge + 1e-9).get('1:opacity'), [reversed ? 0.25 : 0.5]);
  }
});

test('fractional placement preserves jumps between and within keyframe segments', () => {
  const offset = 12.3;
  const frame = (start: number, end: number) => ({
    ...fade(1, {
      type: 'keyframes',
      duration: 1000,
      frames: [
        { offset: start, value: 0.25, curve: { steps: 2, jump: 'start' } },
        { offset: end, value: 0.75 },
      ],
    }),
    at: { offset },
  });
  const edge = offset + 500;
  const between = frame(0.5, 1);
  assert.ok(values(between, edge - 1e-9).get('1:opacity')![0]! <= 0.25);
  assert.deepEqual(values(between, edge).get('1:opacity'), [0.5]);
  const within = frame(0.25, 0.75);
  assert.deepEqual(values(within, edge - 1e-9).get('1:opacity'), [0.5]);
  assert.deepEqual(values(within, edge).get('1:opacity'), [0.75]);
});
