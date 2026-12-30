import { createRef } from 'react';
import { expect, test } from 'vitest';
import { View, useAnimatedValue, type NodeHandle } from '../../src/core.ts';
import { createRetainedHarness } from '../support/retained-harness.ts';
import { expectClose } from '../support/motion-samples.ts';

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
    const layer = h.present(target, time)!;
    return { time, model: h.layer(target)!.opacity, opacity: layer.opacity, x: layer.translateX };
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
        expectClose(frame[key], a.frames[i]![key], 0, `frame ${i}.${key}`);
    });
  const altered = a.frames.map((f) => ({ ...f }));
  altered[2]!.opacity = 1;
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
  const id = left.current!.id;
  a.destroy();
  expect(a.layer(id)).toBeUndefined();
  expect(() => a.present(id, 1)).toThrow(/No accepted/);
  expect(b.present(right, 1)?.opacity).toBe(1);
  b.destroy();
});
