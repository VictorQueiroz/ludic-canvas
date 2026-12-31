import { createRef } from 'react';
import { expect, test } from 'vitest';
import { RetainedLayerDecoder, RecordingRenderer, View, useAnimatedValue, type NodeHandle } from '../../src/core.ts';
import { createRetainedHarness } from '../support/retained-harness.ts';
import { createMotionHarness, recordTransitions } from '../support/motion-harness.ts';
import { expectClose } from '../support/motion-samples.ts';
import { present } from '../../src/present.ts';
import { nth } from '../support/narrow.ts';

const linear = { type: 'timing', duration: 100, curve: 'linear' } as const;
async function replay() {
  const h = createRetainedHarness();
  const target = createRef<NodeHandle>();
  let offset!: ReturnType<typeof useAnimatedValue>;
  function Card({ opacity }: { opacity: number }) {
    offset = useAnimatedValue(0);
    return (
      <View
        ref={target}
        layer
        transition={linear}
        style={{ width: 40, height: 30, background: '#fff', opacity, translateX: offset.linear(2) }}
      />
    );
  }
  const sample = (time: number) => {
    const layer = present(h.present(target, time), 'present()');
    return { time, model: present(h.layer(target), 'layer()').opacity, opacity: layer.opacity, x: layer.translateX };
  };
  try {
    await h.render(<Card opacity={1} />);
    const done = offset.animateTo(10, linear);
    await h.render(<Card opacity={0.5} />);
    const frames = [sample(0), sample(50)];
    h.rejectNext();
    await expect(h.render(<Card opacity={1} />)).rejects.toThrow('Rejected test submission');
    frames.push(sample(50));
    h.frame();
    frames.push(sample(50), sample(100), sample(150));
    await done;
    return { frames, transactions: h.transactions };
  } finally {
    h.destroy();
  }
}

test('replays bindings, rejected replacement and reversal with independent model and presentation samples', async () => {
  const a = await replay();
  expect(await replay()).toEqual(a);
  expect(a.frames.map((f) => [f.model, f.opacity, f.x])).toEqual([
    [0.5, 1, 0],
    [0.5, 0.75, 10],
    [0.5, 0.75, 10],
    [1, 0.75, 10],
    [1, 0.875, 20],
    [1, 1, 20],
  ]);
  expect(a.transactions).toContainEqual(expect.objectContaining({ rejected: true }));
  const compare = (frames: typeof a.frames) =>
    frames.forEach((frame, i) => {
      for (const key of ['model', 'opacity', 'x'] as const)
        expectClose(frame[key], nth(a.frames, i)[key], 0, `frame ${i}.${key}`);
    });
  const altered = a.frames.map((f) => ({ ...f }));
  nth(altered, 2).opacity = 1;
  expect(() => compare(altered)).toThrow(/frame 2.opacity/);
});

test('destroying one retained root leaves an independent root sampling', async () => {
  const a = createRetainedHarness(),
    b = createRetainedHarness();
  const left = createRef<NodeHandle>(),
    right = createRef<NodeHandle>();
  const style = { width: 30, height: 30, background: '#fff' };
  await a.render(<View layer ref={left} style={style} />);
  await b.render(<View layer ref={right} style={style} />);
  const id = present(left.current, 'mounted node').id;
  expect(a.renderer.frame.commands.length).toBeGreaterThan(0);
  a.destroy();
  expect(a.renderer.destroyed).toBe(true);
  expect(a.renderer.frame.commands).toHaveLength(0);
  expect(a.renderer.frame.resources).toEqual([]);
  expect(b.renderer.destroyed).toBe(false);
  expect(b.renderer.frame.commands.length).toBeGreaterThan(0);
  expect(a.layer(id)).toBeUndefined();
  expect(() => a.present(id, 1)).toThrow(/No accepted/);
  expect(b.present(right, 1)?.opacity).toBe(1);
  b.destroy();
});

test('replays a mixed style locally through reversal and live reduction even on a capable host', async () => {
  const card = (active: boolean) => (
    <View
      transition={linear}
      style={{
        width: 40,
        height: 20,
        corners: { topLeft: { shape: 'scoop', radius: 4 } },
        translateX: active ? 20 : 0,
        opacity: active ? 0.5 : 1,
        background: active ? '#0000ff' : '#ff0000',
      }}
    />
  );
  async function trace(ui: ReturnType<typeof createMotionHarness>) {
    try {
      const frames = await recordTransitions(ui, [
        { time: 0, render: card(false) },
        { time: 0, render: card(true) },
        { time: 40 },
        { time: 40, render: card(false) },
        { time: 65 },
        { time: 65, action: () => ui.root.setReducedMotion(true) },
        { time: 165 },
      ]);
      const decoder = new RetainedLayerDecoder();
      return frames.map((frame) => {
        expect(frame.animations).toBeUndefined();
        return decoder.decode(frame).commands;
      });
    } finally {
      ui.destroy();
    }
  }
  const local = await trace(
    createMotionHarness({ renderer: new RecordingRenderer({ version: 2 }), retainFrame: true }),
  );
  expect(local[2]).not.toEqual(local[0]);
  expect(local[3]).toEqual(local[2]);
  expect(local[4]).not.toEqual(local[3]);
  for (let run = 0; run < 2; run++) expect(await trace(createRetainedHarness())).toEqual(local);
});
