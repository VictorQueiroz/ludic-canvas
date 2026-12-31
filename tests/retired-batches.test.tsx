import { useState, useLayoutEffect } from 'react';
import { expect, test } from 'vitest';
import { DrawOp, Line, RectBatch, View } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { nth } from './support/narrow.ts';

const exit = { opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } } as const;
test.for(['batch', 'ancestor'])(
  'freeze borrowed columns at the last paint before exit of the %s',
  async (owner, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const columns = {
      x: new Float32Array([5, 30]),
      y: [6, 40],
      width: [7, 10],
      height: [8, 10],
      colorIndex: [0, 0],
      palette: ['#ff0000', '#00ff00'],
    };
    const scene = (key: string, version: number) => {
      const batch = (
        <RectBatch
          key={key}
          style={{ width: 160, height: 160 }}
          count={1}
          {...columns}
          version={version}
          exit={owner === 'batch' ? exit : undefined}
        />
      );
      return owner === 'batch' ? (
        batch
      ) : (
        <View key={key} exit={exit}>
          <View>{batch}</View>
        </View>
      );
    };
    await ui.render(scene('a', 1));
    columns.x[0] = 10;
    const first = nth(commands(await ui.render(scene('a', 2)), DrawOp.Rect), 0);
    expect(first[1]).toBe(10);
    columns.x[0] = 50;
    columns.y[0] = 51;
    columns.width[0] = 52;
    columns.height[0] = 53;
    columns.colorIndex[0] = 1;
    columns.palette[0] = '#0000ff';
    await ui.render(scene('b', 3));
    columns.x[0] = 60;
    const rows = commands(ui.at(50), DrawOp.Rect);
    expect(rows.map((row) => [...row.slice(1, 9)])).toEqual([
      [10, 6, 7, 8, 0.5, 0, 0, 0.5],
      [60, 51, 52, 53, 0, 1, 0, 1],
    ]);
    expect(commands(ui.at(100), DrawOp.Rect)).toHaveLength(1);
  },
);

test('retiring lines keep their last endpoints for edge distance and painting', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const from: [number, number] = [10, 15],
    to: [number, number] = [25, 30];
  await ui.render(<Line from={from} to={to} width={1} exit={{ ...exit, edge: 'right' }} />);
  from[0] = 70;
  to[0] = 100;
  await ui.render(null);
  expect([...nth(commands(ui.at(50), DrawOp.Line), 0).slice(1, 5)]).toEqual([18, 15, 33, 30]);
});

test('an exit armed during cleanup borrows the columns only until removal', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const x = [12];
  function Scene({ remove }: { remove: boolean }) {
    const [step, setStep] = useState(0);
    useLayoutEffect(() => {
      if (remove && step < 2) setStep(step + 1);
    }, [step, remove]);
    return step === 2 ? null : (
      <View exit={step === 1 ? exit : undefined}>
        <RectBatch
          style={{ width: 100, height: 100 }}
          x={x}
          y={[0]}
          width={[4]}
          height={[4]}
          colorIndex={[0]}
          palette={['#ff0000']}
        />
      </View>
    );
  }
  await ui.render(<Scene remove={false} />);
  await ui.render(<Scene remove />);
  x[0] = 88;
  expect(commands(ui.at(50), DrawOp.Rect)[0]?.[1]).toBe(12);
});

test('a rejected submission cannot replace the accepted batch buffers', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const x = new Float64Array([2]);
  await ui.render(
    <RectBatch
      style={{ width: 100, height: 100 }}
      exit={exit}
      x={x}
      y={[0]}
      width={[4]}
      height={[4]}
      colorIndex={[0]}
      palette={['#ff0000']}
    />,
  );
  x[0] = 15;
  ui.at(10);
  const end = ui.renderer.end.bind(ui.renderer);
  ui.renderer.end = () => {
    end();
    throw new Error('rejected batch');
  };
  try {
    x[0] = 42;
    expect(() => ui.at(20)).toThrow('rejected batch');
    x[0] = 61;
    expect(() => ui.at(30)).toThrow('rejected batch');
  } finally {
    ui.renderer.end = end;
  }
  x[0] = 90;
  await ui.render(null);
  expect(commands(ui.at(70), DrawOp.Rect)[0]?.[1]).toBe(15);
});

test('an armed batch reads only the drawable prefix and never touches its producer after removal', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  let reads = 0,
    retired = false;
  const x = {
    length: 2,
    get 0() {
      if (retired) throw new Error('released column');
      return ++reads;
    },
    get 1(): number {
      throw new Error('outside shortest column');
    },
  };
  const painted = nth(
    commands(
      await ui.render(
        <RectBatch
          exit={exit}
          style={{ width: 100, height: 100 }}
          x={x}
          y={[2]}
          width={[3, 5]}
          height={[4, 6]}
          colorIndex={[0, 0]}
          palette={['#ff0000']}
        />,
      ),
      DrawOp.Rect,
    ),
    0,
  )[1];
  expect(painted).toBe(reads);
  retired = true;
  await ui.render(null);
  expect(commands(ui.at(50), DrawOp.Rect)[0]?.[1]).toBe(painted);
});
