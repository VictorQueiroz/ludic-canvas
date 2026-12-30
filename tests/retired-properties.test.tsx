import { useLayoutEffect, useState } from 'react';
import { expect, test, vi } from 'vitest';
import { DrawOp, View } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';

const exit = { opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } } as const;

test.for(['geometry', 'disabled'])(
  'an exit preserves the accepted %s sample after a rejected model change',
  async (property, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const tile = (changed: boolean) => {
      const width = changed && property === 'geometry' ? 100 : 40;
      return (
        <View
          exit={exit}
          disabled={changed && property === 'disabled'}
          style={{ width, height: 40, background: '#ff0000', borderRadius: width / 10 }}
          transition={0}
          progressBar={{ value: width / 100, color: '#ffff00' }}
        />
      );
    };
    const shown = commands(await ui.render(tile(false)), DrawOp.Rect);
    expect(shown.map((row) => [row[3], row[8], row[9]])).toEqual([
      [40, 1, 4],
      [16, 1, 0],
    ]);
    vi.spyOn(ui.renderer, 'submit').mockImplementationOnce(() => {
      throw Error('rejected');
    });
    await expect(ui.render(tile(true))).rejects.toThrow('rejected');
    expect(commands(await ui.render(null), DrawOp.Rect)).toEqual(shown);
    expect(commands(ui.at(50), DrawOp.Rect).map((row) => [row[3], row[8], row[9]])).toEqual([
      [40, 0.5, 4],
      [16, 0.5, 0],
    ]);
  },
);

test('a rejected disarm cannot clear the accepted exit snapshot', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  function Scene({ step }: { step: 'show' | 'disarm' | 'remove' }) {
    const [removed, setRemoved] = useState(false);
    useLayoutEffect(() => {
      if (step === 'remove') setRemoved(true);
    }, [step]);
    if (removed) return null;
    return (
      <View
        exit={step === 'disarm' ? undefined : exit}
        style={{ width: step === 'show' ? 40 : 100, height: 40, background: step === 'show' ? '#ff0000' : '#0000ff' }}
      />
    );
  }
  const shown = commands(await ui.render(<Scene step="show" />), DrawOp.Rect);
  expect(shown).toHaveLength(1);
  vi.spyOn(ui.renderer, 'submit').mockImplementationOnce(() => {
    throw Error('rejected');
  });
  await expect(ui.render(<Scene step="disarm" />)).rejects.toThrow('rejected');
  expect(commands(await ui.render(<Scene step="remove" />), DrawOp.Rect)).toEqual(shown);
});

test('retrying a rejected keyed return resumes an interrupted progress tween only once', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const tile = (value: number) => (
    <View
      key="tile"
      exit={exit}
      style={{ width: 100, height: 40, background: '#ff0000' }}
      transition={exit.animation}
      progressBar={{ value, color: '#00ff00' }}
    />
  );
  const width = (time: number) => commands(ui.at(time), DrawOp.Rect)[1]?.[3];
  await ui.render(tile(0));
  await ui.render(tile(1));
  expect(width(25)).toBe(25);
  await ui.render(null);
  expect(width(50)).toBe(25);
  ui.clock.set(75);
  vi.spyOn(ui.renderer, 'submit').mockImplementationOnce(() => {
    throw Error('rejected');
  });
  await expect(ui.render(tile(1))).rejects.toThrow('rejected');
  expect(width(80)).toBe(25);
  expect(width(105)).toBe(50);
});
