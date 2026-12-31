import { expect, test } from 'vitest';
import { DrawOp, RecordingRenderer, type LayerProperties } from '../src/core.ts';
import { Timelines } from '../src/motion/timeline.ts';
import { LayerSnapshots, expectLayer } from './support/layer-snapshots.ts';
import { capable } from './support/narrow.ts';

const transform = { translateX: 0, translateY: 4, scaleX: 2, scaleY: 0.5, rotation: Math.PI / 3 };
const box: LayerProperties = {
  ...transform,
  x: 0,
  y: 1,
  w: 40,
  h: 26,
  anchorX: 0.25,
  anchorY: 0.5,
  opacity: 0.8,
  cornerRadius: 2,
  clip: true,
};
const red = [0.5, 0, 0, 0.5] as const;
const blue = [0, 0, 1, 1] as const;

test('nested layers keep their own colors and transforms across parent and child reuse', () => {
  const r = capable(new RecordingRenderer({ version: 2 }), 'openLayer', 'closeLayer');
  const snapshots = new LayerSnapshots();
  const ref = { current: { id: 2 } };
  function send(x: number, childX: number, colored = true) {
    r.begin(100, 100, 0);
    r.openLayer(1, { ...box, x });
    r.openLayer(2, { ...box, x: childX });
    if (colored) r.rect(0, 0, 20, 20, blue);
    r.closeLayer();
    r.rect(0, 0, 30, 10, red);
    r.rect(0, 10, 30, 10, blue);
    r.closeLayer();
    r.end();
    return snapshots.read(r.frame);
  }
  const first = send(1, 2);
  expect([...first.keys()]).toEqual([1, 2]);
  expectLayer(first.get(1), { ...box, x: 1, color: red, reused: false, parent: undefined });
  expectLayer(first.get(2), { parent: 1, transform, color: blue, reused: false });
  send(12, 2);
  expect(r.frame.commands[0]).toBe(DrawOp.LayerReuse);
  expectLayer(snapshots.layer(1), { x: 12, reused: true, color: red });
  expectLayer(snapshots.layer(ref), { x: 2, parent: 1, reused: true, color: blue });
  send(15, 7);
  expectLayer(snapshots.layer(1), { reused: false });
  expectLayer(snapshots.layer(ref.current), { x: 7, reused: true, color: blue });
  send(15, 7, false);
  expectLayer(snapshots.layer(2), { color: undefined, reused: false });
  expectLayer(first.get(2), { x: 2, color: blue });
  expect(() => expectLayer(snapshots.layer(2), { color: blue })).toThrow(/layer 2 color/);
  expect(() => expectLayer(first.get(1), { opacity: 0.9 })).toThrow(/layer 1 opacity/);
  expect(() => snapshots.layer({ current: null })).toThrow(/mounted/);
  r.dispose();
});

test('rejecting a delta, clearing, or switching back to v1 removes stale snapshots', () => {
  const r = capable(new RecordingRenderer({ version: 2 }), 'openLayer', 'closeLayer');
  const snapshots = new LayerSnapshots();
  function send() {
    r.begin(100, 100, 0);
    r.openLayer(1, box);
    r.closeLayer();
    r.end();
    return r.frame;
  }
  const full = send(),
    delta = send();
  snapshots.read(full);
  expect(() => snapshots.read({ ...full, commands: full.commands.slice(0, -1) })).toThrow(/Invalid draw frame/);
  expect(snapshots.layer(1)).toBeUndefined();
  expect(() => snapshots.read(delta)).toThrow(/Unknown retained/);
  snapshots.read(full);
  snapshots.clear();
  expect(() => expectLayer(snapshots.layer(1), {})).toThrow(/not in the frame/);
  snapshots.read(full);
  expect(snapshots.read({ ...full, version: 1, commands: new Float32Array() }).size).toBe(0);
  expect(() => snapshots.read(delta)).toThrow(/Unknown retained/);
  r.dispose();
});

test('timeline sampling keeps device units and stable content through a seek and reverse', () => {
  const r = capable(new RecordingRenderer({ version: 2 }), 'openLayer', 'closeLayer');
  const snapshots = new LayerSnapshots();
  const clock = new Timelines();
  clock.apply(
    [
      {
        type: 'create',
        timeline: 1,
        sequence: 1,
        description: {
          type: 'step',
          tracks: [
            {
              layer: 1,
              property: 'translateX',
              from: 0,
              to: 40,
              units: { length: 2 },
              spec: { type: 'timing', duration: 100, curve: 'linear' },
            },
          ],
        },
      },
      { type: 'play', timeline: 1, sequence: 2 },
    ],
    0,
  );
  function read(time: number) {
    clock.sample(time);
    const translateX = clock.presented(1, 'translateX');
    if (typeof translateX !== 'number') throw new Error('Missing timeline sample');
    r.begin(100, 100, time / 1000);
    r.openLayer(1, { ...box, translateX });
    r.rect(0, 0, 30, 10, red);
    r.closeLayer();
    r.end();
    return snapshots.read(r.frame).get(1);
  }
  expectLayer(read(0), { translateX: 0, reused: false });
  expectLayer(read(50), { translateX: 40, reused: true });
  clock.apply(
    [
      { type: 'seek', timeline: 1, sequence: 3, time: 75 },
      { type: 'reverse', timeline: 1, sequence: 4 },
    ],
    50,
  );
  expectLayer(read(50), { translateX: 60, reused: true });
  expectLayer(read(125), { translateX: 0, color: red, reused: true });
  expect(clock.takeEvents()).toEqual([{ phase: 'finished', timeline: 1, sequence: 4, time: 0 }]);
  r.dispose();
});
