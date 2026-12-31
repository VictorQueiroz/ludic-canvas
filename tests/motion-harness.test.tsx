import { useEffect, useState } from 'react';
import { expect, test, vi } from 'vitest';
import { View, Image, Text, DrawOp } from '../src/core.ts';
import { createMotionHarness, commands } from './support/motion-harness.ts';
import { exactly, nth } from './support/narrow.ts';

const card = (translateX: number, opacity = 1, background = '#ff0000') => (
  <View transition={200} style={{ left: 20, top: 30, width: 50, height: 40, background, opacity, translateX }} />
);

test('samples drawn position and premultiplied color at exact times, including interrupted targets', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ start: 1000 });
  onTestFinished(ui.destroy);
  await ui.render(card(0));
  await ui.render(card(100, 0.5, '#0000ff'));
  const [start, half] = exactly(ui.sample([1000, 1100]), 2);
  // The default curve has traveled seven eighths at the midpoint.
  expect([...nth(commands(start, DrawOp.Rect), 0).slice(1, 9)]).toEqual([20, 30, 50, 40, 1, 0, 0, 1]);
  const alpha = 0.5625;
  expect([...nth(commands(half, DrawOp.Rect), 0).slice(1, 9)]).toEqual([
    107.5,
    30,
    50,
    40,
    alpha / 8,
    0,
    (7 * alpha) / 8,
    alpha,
  ]);
  await ui.render(card(0));
  expect(nth(commands(ui.advance(100), DrawOp.Rect), 0)[1]).toBeCloseTo(20 + 87.5 / 8);
  expect(nth(commands(ui.advance(100), DrawOp.Rect), 0)[1]).toBe(20);
  expect(nth(commands(half, DrawOp.Rect), 0)[1]).toBe(107.5);
  expect(() => ui.at(1000)).toThrow(/cannot go back/);
});

test('enters from mount time and respects reduced motion on an independent root', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ start: 500 });
  const reduced = createMotionHarness({ reducedMotion: true });
  onTestFinished(ui.destroy);
  onTestFinished(reduced.destroy);
  const content = (
    <View enter={{ opacity: 0, translateY: 20, duration: 300 }} style={{ top: 30, background: '#00ff00' }} />
  );
  await ui.render(content);
  await reduced.render(content);
  expect(commands(ui.frame(), DrawOp.Rect)).toHaveLength(0);
  const [mid, end] = exactly(ui.sample([650, 800]), 2);
  expect(nth(commands(mid, DrawOp.Rect), 0)[2]).toBe(32.5);
  expect(nth(commands(end, DrawOp.Rect), 0)[2]).toBe(30);
  expect(nth(commands(reduced.frame(), DrawOp.Rect), 0)[2]).toBe(30);
  expect(reduced.clock.now()).toBe(0);
});

test('uses scaled nested percentage boxes and reports layout changes once', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ width: 200, height: 120, scale: 2 });
  onTestFinished(ui.destroy);
  const changed = vi.fn();
  await ui.render(
    <View style={{ left: 4, top: 6, width: '50%' }}>
      <View onLayout={changed} style={{ left: '10%', top: 5, width: '50%', background: '#abcdef' }} />
    </View>,
  );
  expect([...nth(commands(ui.frame(), DrawOp.Rect), 0).slice(1, 5)]).toEqual([28, 22, 100, 240]);
  ui.host.resize(400, 120);
  await ui.flush();
  expect(changed).toHaveBeenCalledTimes(2);
  expect(changed).toHaveBeenLastCalledWith({ x: 20, y: 5, width: 100, height: 120 });
});

test('flushes effect updates before painting without advancing time, and tears down once', async () => {
  const ui = createMotionHarness();
  const cleanup = vi.fn();
  function Moving() {
    const [x, setX] = useState(0);
    useEffect(() => {
      setX(100);
      return cleanup;
    }, []);
    return card(x);
  }
  await ui.render(<Moving />);
  expect(nth(commands(ui.frame(), DrawOp.Rect), 0)[1]).toBe(120);
  expect(ui.clock.now()).toBe(0);
  ui.destroy();
  ui.destroy();
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(ui.host.destroyed).toBe(true);
  expect(ui.renderer.destroyed).toBe(true);
  expect(() => ui.frame()).toThrow(/destroyed/);
  expect(() => ui.layout.create()).toThrow(/disposed/);
});

test('uses fixed glyph advances and derives control labels from current children only', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ blankImages: true });
  onTestFinished(ui.destroy);
  const render = (file: string, label?: string) =>
    ui.render(
      <View role="region" label="Files">
        <View role="button" label={label} onPress={() => {}}>
          <Text style={{ fontSize: 10 }}>Open</Text>
          <View label={file} />
          <Image src="icon" />
        </View>
      </View>,
    );
  await render('First');
  const button = () => ui.host.semantics.find((n) => n.role === 'button');
  expect(button()?.label).toBe('Open First');
  expect(button()?.parent).toBe(ui.host.semantics.find((n) => n.role === 'region')?.key);
  expect(ui.host.semantics.some((n) => n.role === 'text')).toBe(false);
  expect(commands(ui.frame(), DrawOp.Glyph).map((g) => g[1])).toEqual([0, 6, 12, 18]);
  expect(commands(ui.renderer.frame, DrawOp.Image)).toHaveLength(0);
  await render('Second');
  expect(button()?.label).toBe('Open Second');
  await render('Second', 'Override');
  expect(button()?.label).toBe('Override');
});

test('fails a render on React and painter errors rather than returning stale commands', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  function Broken(): never {
    throw new Error('broken render');
  }
  await expect(ui.render(<Broken />)).rejects.toThrow('broken render');
  await expect(ui.render(<Image src="not-configured" />)).rejects.toThrow('No image provider');
});

test('does not replay old commands for a suspended surface', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  await ui.render(card(0));
  ui.host.resize(0, 0);
  expect(() => ui.frame()).toThrow(/suspended/);
  ui.host.resize(120, 80);
  expect(ui.frame().width).toBe(120);
});

test('waits for asynchronous host actions, then paints the updated control on the same tick', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  function Toggle() {
    const [on, set] = useState(false);
    return (
      <View
        id="toggle"
        label={on ? 'On' : 'Off'}
        onPress={() => set(!on)}
        style={{ background: on ? '#ffffff' : '#000000' }}
      />
    );
  }
  await ui.render(<Toggle />);
  const pending = ui.flush(async () => {
    await ready;
    ui.host.activate('toggle');
  });
  await expect(ui.flush()).rejects.toThrow(/Await one React flush/);
  await new Promise<void>((resolve) => setImmediate(resolve));
  release();
  const next = await pending;
  expect(nth(commands(next, DrawOp.Rect), 0)[5]).toBe(1);
  expect(ui.host.semantics[0]?.label).toBe('On');
  expect(ui.clock.now()).toBe(0);
});

test('reports an onLayout failure in the render that caused it', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  await expect(
    ui.render(
      <View
        onLayout={() => {
          throw new Error('bad box');
        }}
      />,
    ),
  ).rejects.toThrow('bad box');
});

test('settles chained layout updates before returning the drawing at the same time', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ start: 125 });
  onTestFinished(ui.destroy);
  function Measure() {
    const [width, setWidth] = useState(40);
    return <View onLayout={(box) => setWidth(Math.min(80, box.width + 20))} style={{ width, background: '#000000' }} />;
  }
  const result = await ui.render(<Measure />);
  expect(nth(commands(result, DrawOp.Rect), 0)[3]).toBe(80);
  expect(ui.clock.now()).toBe(125);
});

test('rejects a layout feedback loop and releases the React flush guard', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  function Loop() {
    const [width, setWidth] = useState(20);
    return <View onLayout={(box) => setWidth(box.width === 20 ? 10 : 20)} style={{ width }} />;
  }
  await expect(ui.render(<Loop />)).rejects.toThrow(/layout.*settle/i);
  const result = await ui.render(card(0));
  expect(commands(result, DrawOp.Rect)).toHaveLength(1);
});

test('a stepped property reaches its endpoint on a fractional frame boundary', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ start: 24.1 });
  onTestFinished(ui.destroy);
  const step = (translateX: number) => (
    <View
      transition={{ translateX: { duration: 1000, curve: { steps: 1 } } }}
      style={{ width: 50, height: 50, background: '#ffffff', translateX }}
    />
  );
  await ui.render(step(0));
  await ui.render(step(100));
  const x = (time: number) => nth(commands(ui.at(time), DrawOp.Rect), 0)[1];
  expect(x(1024.099)).toBe(0);
  expect(x(1024.1)).toBe(100);
});
