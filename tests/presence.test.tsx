import { createRef, useState, useLayoutEffect } from 'react';
import { readFile } from 'node:fs/promises';
import { expect, test, vi } from 'vitest';
import { createPortableUI, createHeadlessHost, FontBook, ManualClock, RecordingRenderer } from '../src/core.ts';
import { updateScroll } from '../src/scroll.ts';
import type { HostNode } from '../src/runtime/nodes.ts';
import { FixedLayout } from './support/fixed-layout.ts';
import { LayerSnapshots } from './support/layer-snapshots.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import {
  animate,
  parallel,
  createTimeline,
  type NodeHandle,
  TextInput,
  Image,
  Line,
  Text,
  createScrollHandle,
  useAnimatedValue,
  useTimeline,
  View,
  DrawOp,
  combine,
  slide,
  fade,
  defaultPlatformMotion,
  type ViewProps,
} from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';
const timing = { type: 'timing', duration: 100, curve: 'linear' } as const;
const item = (key = 'card', props: ViewProps = {}) => (
  <View
    key={key}
    id={key}
    focusable
    label="Card"
    style={{ width: 40, height: 20, background: '#ff0000' }}
    exit={{ opacity: 0, animation: timing }}
    {...props}
  />
);

test('exit is drawn but leaves focus, semantics and input immediately', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  await ui.render(item());
  expect(ui.root.focus('card')).toBe(true);
  await ui.render(null);
  expect(ui.root.focus('card')).toBe(false);
  expect(ui.host.semantics.find((n) => n.id === 'card')).toBeUndefined();
  expect(ui.root.isPointerOverUI({ x: 10, y: 10 })).toBe(false);
  expect(commands(ui.at(50), DrawOp.Rect)[0]?.[8]).toBeCloseTo(0.5);
  expect(commands(ui.at(100), DrawOp.Rect)).toHaveLength(0);
});

test('revival takes the presented value without duplicating a key', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  await ui.render(item());
  await ui.render(null);
  ui.at(50);
  const frame = await ui.render(item());
  expect(commands(frame, DrawOp.Rect)).toHaveLength(1);
  expect(commands(frame, DrawOp.Rect)[0]?.[8]).toBeCloseTo(0.5);
  expect(commands(ui.at(100), DrawOp.Rect)[0]?.[8]).toBeCloseTo(0.75);
  expect(commands(ui.at(150), DrawOp.Rect)[0]?.[8]).toBe(1);
});

test('unrelated replacement remains independent of the outgoing key', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  await ui.render(item());
  await ui.render(item('other'));
  expect(commands(ui.at(50), DrawOp.Rect)).toHaveLength(2);
  expect(commands(ui.at(100), DrawOp.Rect)).toHaveLength(1);
});

test('a combined edge and fade uses the measured size', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  await ui.render(item('card', combine(fade({ animation: timing }), slide('right'))));
  const rect = commands(ui.at(50), DrawOp.Rect)[0];
  expect(rect?.[1]).toBeCloseTo(20);
  expect(rect?.[8]).toBeCloseTo(0.5);
});

test.each([
  { duration: 0 },
  { animation: { ...timing, repeat: 'forever' as const } },
  { animation: { ...timing, speed: 0 } },
])('non-running exits cannot leave an opaque retained node: %o', async (options) => {
  for (const reducedMotion of [false, true]) {
    const ui = createMotionHarness({ reducedMotion });
    try {
      await ui.render(item('card', { exit: { translateY: 30, ...options } }));
      expect(commands(await ui.render(null), DrawOp.Rect)).toHaveLength(0);
      expect(commands(ui.at(200), DrawOp.Rect)).toHaveLength(0);
    } finally {
      ui.destroy();
    }
  }
});

test('reduced motion distinguishes instantaneous removal, stationary fades and explicit motion', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ reducedMotion: true });
  onTestFinished(() => ui.destroy());
  await ui.render(
    ['instant', 'crossfade', 'keep'].map((rule) =>
      item(rule, {
        exit: { translateX: 40, animation: timing, reducedMotion: rule as 'instant' | 'crossfade' | 'keep' },
      }),
    ),
  );
  expect(commands(await ui.render(null), DrawOp.Rect)).toHaveLength(2);
  const [fade, keep] = commands(ui.at(50), DrawOp.Rect);
  expect(fade?.[1]).toBe(0);
  expect(fade?.[8]).toBeGreaterThan(0);
  expect(fade?.[8]).toBeLessThan(1);
  expect(keep?.[1]).toBe(20);
  expect(keep?.[8]).toBe(1);
  expect(commands(ui.at(100), DrawOp.Rect)).toHaveLength(1);
  expect(commands(ui.at(250), DrawOp.Rect)).toHaveLength(0);
});

test('a delayed entry reverses from its last sample, including across repeated removals', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(() => ui.destroy());
  const card = item('card', fade({ animation: timing, delay: 20 }));
  await ui.render(card);
  expect(commands(ui.at(15), DrawOp.Rect)).toHaveLength(0);
  expect(commands(ui.at(70), DrawOp.Rect)[0]?.[8]).toBeCloseTo(0.5);
  await ui.render(null);
  expect(commands(ui.at(140), DrawOp.Rect)[0]?.[8]).toBeCloseTo(0.25);
  await ui.render(card);
  expect(commands(ui.at(190), DrawOp.Rect)[0]?.[8]).toBeCloseTo(0.625);
  await ui.render(null);
  expect(commands(ui.at(260), DrawOp.Rect)[0]?.[8]).toBeCloseTo(0.3125);
  expect(commands(ui.at(310), DrawOp.Rect)).toHaveLength(0);
});

test('exiting a parent removes the complete subtree from interaction', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  await ui.render(
    <View style={{ width: 50, height: 30 }} exit={slide('right', { distance: 12, animation: timing }).exit}>
      {item()}
    </View>,
  );
  expect(ui.root.focus('card')).toBe(true);
  await ui.render(null);
  expect(commands(ui.at(50), DrawOp.Rect)[0]?.[1]).toBe(6);
  expect(ui.root.focus('card')).toBe(false);
  expect(ui.root.isPointerOverUI({ x: 12, y: 10 })).toBe(false);
  expect(ui.host.semantics.find((n) => n.id === 'card')).toBeUndefined();
});

test('Yoga reflows a sibling immediately while an exiting child stays at its painted position', async ({
  onTestFinished,
}) => {
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const clock = new ManualClock();
  const renderer = new RecordingRenderer();
  const host = createHeadlessHost({ width: 400, height: 300 }, { clock });
  const root = createPortableUI({ host, layout, renderer, fonts: new FontBook() });
  onTestFinished(() => root.destroy());
  const stack = (show: boolean) => (
    <View style={{ width: 100, height: 100, translateY: show ? 20 : 10 }}>
      {show && item()}
      <View key="row" style={{ width: 40, height: 20, background: '#0000ff' }} />
    </View>
  );
  function positions() {
    root.frame();
    return commands(renderer.frame, DrawOp.Rect).map((r) => r[2]);
  }
  root.render(stack(true));
  await vi.waitFor(() => expect(positions()).toEqual([20, 40]));
  root.render(stack(false));
  await vi.waitFor(() => expect(positions()).toEqual([20, 10]));
  clock.set(100);
  expect(positions()).toEqual([10]);
});

test('a layout effect can arm an exit just before removing a painted row', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  function Row({ remove }: { remove: boolean }) {
    const [stage, setStage] = useState(0);
    useLayoutEffect(() => {
      if (remove && stage < 2) setStage(stage + 1);
    }, [stage, remove]);
    return stage === 2 ? null : item('card', { exit: stage === 1 ? { opacity: 0, animation: timing } : undefined });
  }
  await ui.render(<Row remove={false} />);
  await ui.render(<Row remove />);
  expect(commands(ui.at(50), DrawOp.Rect)[0]?.[8]).toBeCloseTo(0.5);
});

test('a spring slide becomes a stationary platform fade with reduced motion', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ reducedMotion: true });
  onTestFinished(() => ui.destroy());
  await ui.render(item('card', slide('left', { animation: { type: 'spring' } })));
  const rect = commands(ui.at(120), DrawOp.Rect)[0];
  expect(rect?.[1]).toBe(0);
  expect(rect?.[8]).toBeGreaterThan(0);
  expect(rect?.[8]).toBeLessThan(1);
  expect(commands(ui.at(250), DrawOp.Rect)[0]?.[8]).toBe(1);
});

test('an outgoing press releases capture and fades from the last interaction sample', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const cancel = vi.fn();
  const press = vi.fn();
  await ui.render(item('card', { onPress: press, onPointerCancel: cancel, pressStyle: { opacity: 0.25 } }));
  const event = { x: 5, y: 5, pointerType: 'mouse', pointerId: 7, button: 0 };
  ui.host.dispatch({ type: 'pointerdown', ...event });
  ui.at(1);
  const opacity = nth(nth(commands(ui.at(31), DrawOp.Rect), 0), 8);
  expect(opacity).toBeLessThan(1);
  expect(ui.host.hasPointerCapture(7)).toBe(true);
  await ui.render(null);
  expect(ui.host.hasPointerCapture(7)).toBe(false);
  expect(cancel).toHaveBeenCalledTimes(1);
  ui.host.dispatch({ type: 'pointerup', ...event });
  expect(press).not.toHaveBeenCalled();
  expect(nth(commands(ui.at(81), DrawOp.Rect), 0)[8]).toBeCloseTo(opacity / 2);
});

for (const [pointerType, x] of [
  ['mouse', 193],
  ['touch', 20],
] as const)
  test(`an exiting scroll region releases the active ${pointerType} drag`, async ({ onTestFinished }) => {
    const ui = createMotionHarness();
    onTestFinished(ui.destroy);
    await ui.render(
      <View style={{ width: 200, height: 100, overflow: 'scroll' }} exit={{ opacity: 0, animation: timing }}>
        <View style={{ width: 200, height: 400, flexShrink: 0, background: '#00ff00' }} />
      </View>,
    );
    ui.host.dispatch({ type: 'pointerdown', pointerType, pointerId: 9, button: 0, x, y: 15 });
    expect(ui.host.hasPointerCapture(9)).toBe(true);
    await ui.render(null);
    expect(ui.host.hasPointerCapture(9)).toBe(false);
    expect(ui.root.isPointerOverUI({ x, y: 15 })).toBe(false);
  });

test('an exiting pane keeps breathing on the root clock without applying opacity twice', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true, motion: { ...defaultPlatformMotion, animationScale: 2 } });
  onTestFinished(ui.destroy);
  const first = await ui.render(
    item('card', {
      style: { width: 60, height: 40, background: '#fff', breathe: 0.5, glow: { color: '#fff', pulse: 0.7 } },
    }),
  );
  const phase = nth(nth(commands(first, DrawOp.Glow), 0), 11);
  ui.at(600);
  await ui.render(null);
  const midway = ui.at(700);
  const breath = 1 - 0.5 * (0.5 + 0.5 * Math.sin(1.3 * 0.35 + phase));
  expect(nth(commands(midway, DrawOp.Rect), 0)[8]).toBeCloseTo(0.5 * breath, 5);
  expect(commands(ui.at(800), DrawOp.Rect)).toHaveLength(0);
});

test('exit retains the last bound pose after its hook owner unmounts', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  function Panel() {
    const x = useAnimatedValue(8);
    return item('card', { style: { width: 40, height: 20, background: '#ff0000', translateX: x } });
  }
  await ui.render(<Panel />);
  await ui.render(null);
  const rect = nth(commands(ui.at(50), DrawOp.Rect), 0);
  expect(rect[1]).toBe(8);
  expect(rect[8]).toBeCloseTo(0.5);
  expect(commands(ui.at(100), DrawOp.Rect)).toHaveLength(0);
});

test('a fade holds the last translated and scaled entrance pose until removal', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const card = item('card', { enter: { translateX: 80, translateY: 20, scale: 2, animation: timing } });
  await ui.render(card);
  const before = nth(commands(ui.at(50), DrawOp.Rect), 0);
  expect([...before.slice(1, 5)]).toEqual([30, 5, 60, 30]);
  expect(commands(await ui.render(null), DrawOp.Rect)[0]).toEqual(before);
  const half = nth(commands(ui.at(100), DrawOp.Rect), 0);
  expect(half.slice(1, 5)).toEqual(before.slice(1, 5));
  expect(half[8]).toBeCloseTo(0.5);
  expect(commands(ui.at(150), DrawOp.Rect)).toHaveLength(0);
});

function timelineRoot(hosted: boolean, scale: number) {
  const clock = new ManualClock();
  const renderer = new RecordingRenderer({ version: 2, timelines: hosted });
  const host = createHeadlessHost({ width: 400, height: 300, scale }, { clock });
  if (hosted) host.presentedTransforms = () => undefined;
  const root = createPortableUI({
    host,
    layout: new FixedLayout(),
    renderer,
    fonts: new FontBook(),
    retainFrame: true,
  });
  return { clock, renderer, root, host };
}

for (const hosted of [false, true])
  test(`exits from a cancelled timeline presentation (host: ${hosted})`, async ({ onTestFinished }) => {
    const { clock, renderer, root } = timelineRoot(hosted, 2);
    onTestFinished(root.destroy);
    const ref = createRef<NodeHandle>();
    root.render(
      <View
        ref={ref}
        style={{ width: 40, height: 20, background: '#ff0000' }}
        exit={{ translateY: 20, animation: timing }}
      />,
    );
    await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
    root.frame();
    const action = createTimeline(
      animate(ref, { translateX: [0, 80], translateY: [0, 8], opacity: [1, 0.5], scale: [1, 2] }, timing),
    );
    action.play();
    root.frame();
    if (hosted) expect(renderer.frame.timelines?.map((c) => c.type)).toEqual(['create', 'play']);
    clock.set(50);
    if (!hosted) root.frame();
    root.render(null);
    await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
    root.frame();
    expect(await action.finished).toBe(false);
    if (hosted) expect(renderer.frame.timelines?.map((c) => c.type)).toEqual(['cancel']);
    const rect = () => nth(commands(renderer.frame, DrawOp.Rect), 0);
    expect([...rect().slice(1, 5)]).toEqual([60, -2, 120, 60]);
    expect(rect()[8]).toBeCloseTo(0.75);
    clock.set(100);
    root.frame();
    expect([...rect().slice(1, 5)]).toEqual([60, 14, 120, 60]);
    expect(rect()[8]).toBeCloseTo(0.75);
    clock.set(150);
    root.frame();
    expect(commands(renderer.frame, DrawOp.Rect)).toHaveLength(0);
  });

for (const hosted of [false, true])
  test(`an exiting subtree freezes all shared timeline targets before cancellation (host: ${hosted})`, async ({
    onTestFinished,
  }) => {
    const { clock, renderer, root } = timelineRoot(hosted, 2);
    onTestFinished(root.destroy);
    const layers = new LayerSnapshots();
    const frame = () => {
      root.frame();
      layers.read(renderer.frame);
    };
    const left = createRef<NodeHandle>(),
      right = createRef<NodeHandle>();
    const style = { width: 40, height: 20, background: '#ff0000' };
    root.render(
      <View exit={{ opacity: 0, animation: timing }}>
        <View layer ref={left} style={style} />
        <View>
          <View layer ref={right} style={style} />
        </View>
      </View>,
    );
    await vi.waitFor(() => expect(right.current).not.toBeNull(), { interval: 2 });
    frame();
    const a = present(left.current, 'mounted node').id,
      b = present(right.current, 'mounted node').id;
    const action = createTimeline(
      parallel([
        animate(left, { translateX: [0, 80], scale: [1, 2] }, timing),
        animate(right, { translateY: [0, 60], opacity: [1, 0.5], background: '#0000ff' }, timing),
      ]),
    );
    action.play();
    frame();
    if (hosted) expect(renderer.frame.timelines?.map((c) => c.type)).toEqual(['create', 'play']);
    clock.set(50);
    if (!hosted) frame();
    const check = (opacity: number) => {
      expect(layers.layer(a)).toMatchObject({ x: 80, scaleX: 1.5, scaleY: 1.5, opacity });
      expect(layers.layer(b)).toMatchObject({ y: 60, opacity: 0.75 * opacity, color: [0.5, 0, 0.5, 1] });
    };
    if (!hosted) check(1);
    root.render(null);
    await vi.waitFor(() => expect(right.current).toBeNull(), { interval: 2 });
    frame();
    expect(await action.finished).toBe(false);
    if (hosted) expect(renderer.frame.timelines?.map((c) => c.type)).toEqual(['cancel']);
    check(1);
    clock.set(100);
    frame();
    check(0.5);
    clock.set(150);
    frame();
    expect(layers.layer(a)).toBeUndefined();
    expect(layers.layer(b)).toBeUndefined();
  });

test('an ancestor fade holds a descendant midway through its entrance', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  await ui.render(
    <View exit={{ opacity: 0, animation: timing }}>
      {item('child', { enter: { translateX: 80, animation: timing } })}
    </View>,
  );
  expect(nth(commands(ui.at(50), DrawOp.Rect), 0)[1]).toBe(40);
  await ui.render(null);
  const half = nth(commands(ui.at(100), DrawOp.Rect), 0);
  expect(half[1]).toBe(40);
  expect(half[8]).toBeCloseTo(0.5);
});

test('retired descendants hold bound values, interaction blends and transitions', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  function Panel({ zoom }: { zoom: number }) {
    const x = useAnimatedValue(8);
    return (
      <View exit={{ opacity: 0, animation: timing }}>
        <View
          onPress={() => {}}
          hoverStyle={{ translateY: 6, background: '#0000ff' }}
          style={{ width: 40, height: 20, background: '#ff0000', translateX: x, scaleX: zoom, scaleY: zoom }}
          transition={{ scaleX: timing, scaleY: timing }}
        />
      </View>
    );
  }
  await ui.render(<Panel zoom={1} />);
  ui.host.dispatch({ type: 'pointermove', x: 18, y: 10, pointerId: 1, pointerType: 'mouse' });
  await ui.render(<Panel zoom={2} />);
  const before = nth(commands(ui.at(50), DrawOp.Rect), 0);
  expect(before[1]).toBe(-2);
  expect(before[7]).toBeGreaterThan(0);
  await ui.render(null);
  const half = nth(commands(ui.at(100), DrawOp.Rect), 0);
  expect(half.slice(1, 5)).toEqual(before.slice(1, 5));
  expect(half[7]).toBeCloseTo(nth(before, 7) * 0.5);
});

for (const firstExits of [true, false])
  test(`retirement preserves a shared hosted pose for a later sibling (first exits: ${firstExits})`, async ({
    onTestFinished,
  }) => {
    const { clock, renderer, root } = timelineRoot(true, 1);
    onTestFinished(root.destroy);
    const refs = [createRef<NodeHandle>(), createRef<NodeHandle>(), createRef<NodeHandle>()];
    const rows = (start: number) =>
      refs.map(
        (ref, i) =>
          i >= start && (
            <View
              key={i}
              ref={ref}
              exit={i || firstExits ? { opacity: 0, animation: timing } : undefined}
              style={{ width: 40, height: 20, top: i * 30, background: '#ff0000' }}
            />
          ),
      );
    root.render(rows(0));
    await vi.waitFor(() => expect(nth(refs, 2).current).not.toBeNull(), { interval: 2 });
    root.frame();
    const action = createTimeline(parallel(refs.map((ref) => animate(ref, { translateX: [0, 80] }, timing))));
    action.play();
    root.frame();
    expect(renderer.frame.timelines?.map((c) => c.type)).toEqual(['create', 'play']);
    clock.set(50);
    root.render(rows(2));
    await vi.waitFor(() => expect(nth(refs, 1).current).toBeNull(), { interval: 2 });
    root.frame();
    expect(await action.finished).toBe(false);
    expect(renderer.frame.timelines?.map((c) => c.type)).toEqual(['cancel']);
    const xs = () => commands(renderer.frame, DrawOp.Rect).map((r) => r[1]);
    expect(xs()).toEqual(firstExits ? [40, 40, 0] : [40, 0]);
    root.render(null);
    await vi.waitFor(() => expect(nth(refs, 2).current).toBeNull(), { interval: 2 });
    clock.set(100);
    root.frame();
    expect(xs()).toEqual(firstExits ? [40, 40, 0] : [40, 0]);
  });

test('unmount revokes focused, editor and semantic actions before another paint', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>(),
    called = vi.fn();
  const other = <View key="other" id="other" label="Other" focusable style={{ width: 30, height: 30 }} />;
  await ui.render([
    <View key="form" ref={ref} exit={{ opacity: 0, animation: timing }}>
      <View
        id="control"
        label="Control"
        focusable
        hotkey="x"
        onPress={called}
        onComposition={called}
        onKeyDown={called}
        onNavigate={() => {
          called();
          return true;
        }}
        onBlur={called}
        style={{ width: 30, height: 30 }}
      />
      <TextInput id="input" label="Input" value="hello" onValueChange={called} style={{ width: 100, height: 40 }} />
    </View>,
    other,
  ]);
  expect(ui.root.focus('control')).toBe(true);
  const key = (id: string) =>
    present(
      ui.host.semantics.find((n) => n.id === id),
      'semantics match',
    ).key;
  const input = key('input'),
    control = key('control');
  ui.root.render([other]);
  await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
  expect(ui.root.activateFocused()).toBe(false);
  expect(ui.root.focus('control')).toBe(false);
  ui.host.dispatch({ type: 'activate', key: control });
  ui.host.dispatch({ type: 'keydown', key: 'x' });
  ui.host.dispatch({ type: 'composition', text: 'x', start: 0, length: 1 });
  ui.host.dispatch({ type: 'edit', key: input, value: 'late', composing: false });
  expect(ui.root.navigate('right')).toBe(true);
  expect(ui.host.focused).toBe(key('other'));
  expect(called).not.toHaveBeenCalled();
  ui.at(1);
  expect(ui.host.semantics.some((n) => n.key === input)).toBe(false);
});

test('separate commits before the next paint sample independent hosted timelines at their removal time', async ({
  onTestFinished,
}) => {
  const { clock, renderer, root } = timelineRoot(true, 1);
  onTestFinished(root.destroy);
  const a = createRef<NodeHandle>(),
    b = createRef<NodeHandle>();
  const row = (ref: typeof a, key: string) => (
    <View
      key={key}
      ref={ref}
      exit={{ opacity: 0, animation: timing }}
      style={{ width: 40, height: 20, background: '#ff0000' }}
    />
  );
  root.render([row(a, 'a'), row(b, 'b')]);
  await vi.waitFor(() => expect(b.current).not.toBeNull(), { interval: 2 });
  root.frame();
  for (const ref of [a, b]) createTimeline(animate(ref, { translateX: [0, 80] }, timing)).play();
  root.frame();
  clock.set(25);
  root.render([row(b, 'b')]);
  await vi.waitFor(() => expect(a.current).toBeNull(), { interval: 2 });
  clock.set(50);
  root.render(null);
  await vi.waitFor(() => expect(b.current).toBeNull(), { interval: 2 });
  root.frame();
  expect(commands(renderer.frame, DrawOp.Rect).map((r) => r[1])).toEqual([20, 40]);
});

test('a mounted control derives its name only from mounted labels while both texts paint', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const button = (name: string) => (
    <View id="toggle" onPress={() => {}}>
      <View>
        <Text key={name} exit={{ opacity: 0, animation: timing }} style={{ width: 100, height: 20 }}>
          {name}
        </Text>
      </View>
    </View>
  );
  const label = () => ui.host.semantics.find((n) => n.id === 'toggle')?.label;
  await ui.render(button('Start'));
  expect(label()).toBe('Start');
  await ui.render(button('Stop'));
  expect(label()).toBe('Stop');
  const both = ui.at(50).commands.length;
  expect(label()).toBe('Stop');
  expect(ui.at(100).commands.length).toBeLessThan(both);
});

test('retained scroll content no longer contributes extent or queued callbacks', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const handle = createScrollHandle(),
    ref = createRef<NodeHandle>(),
    onScroll = vi.fn();
  const area = (show: boolean) => (
    <View scrollHandle={handle} style={{ width: 200, height: 100, overflow: 'scroll' }}>
      {show && (
        <View
          ref={ref}
          exit={{ opacity: 0, animation: timing }}
          onScroll={onScroll}
          style={{ width: 200, height: 300, overflow: 'scroll' }}
        >
          <View style={{ width: 100, height: 500, background: '#ff0000' }} />
        </View>
      )}
    </View>
  );
  await ui.render(area(true));
  expect(handle.getSnapshot().maxOffset).toBe(200);
  const node = ref.current as HostNode;
  onScroll.mockClear();
  node.scrollY = 20;
  updateScroll(node, [], 'publish');
  expect(node.beginExit()).toBe(true);
  await Promise.resolve();
  expect(onScroll).not.toHaveBeenCalled();
  ui.at(0);
  expect(handle.getSnapshot().maxOffset).toBe(0);
  expect(nth(commands(ui.at(50), DrawOp.Rect), 0)[8]).toBeCloseTo(0.5);
});

test('relative line entry and exit transform endpoints, stroke and dash on the same clock', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ scale: 2, retainFrame: true });
  onTestFinished(ui.destroy);
  const pose = { translateX: 80, translateY: 20, scale: 2, animation: timing };
  const scene = (show: boolean) => (
    <View style={{ left: 10, top: 20, width: 100, height: 40 }}>
      {show && <Line relative from={[0, 0]} to={[1, 1]} width={4} dash={6} enter={pose} exit={pose} />}
    </View>
  );
  await ui.render(scene(true));
  const line = (time: number) => nth(commands(ui.at(time), DrawOp.Line), 0);
  const midway = line(50);
  expect([...midway.slice(1, 5)]).toEqual([50, 40, 350, 160]);
  expect([...midway.slice(9, 11)]).toEqual([12, 18]);
  expect([...line(100).slice(1, 5)]).toEqual([20, 40, 220, 120]);
  await ui.render(scene(false));
  expect(line(150)).toEqual(midway);
  expect(commands(ui.at(200), DrawOp.Line)).toHaveLength(0);
});

test('line exits interrupt a timeline at the drawn endpoints before continuing the slide', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  await ui.render(
    <Line ref={ref} from={[0, 0]} to={[40, 20]} exit={{ translateX: 80, scale: 1, animation: timing }} />,
  );
  const action = createTimeline(animate(ref, { translateX: [0, 40], scale: [1, 2] }, timing));
  action.seek(50);
  const sample = nth(commands(ui.at(0), DrawOp.Line), 0);
  expect([...sample.slice(1, 5)]).toEqual([10, -5, 70, 25]);
  expect(commands(await ui.render(null), DrawOp.Line)[0]).toEqual(sample);
  expect([...nth(commands(ui.at(50), DrawOp.Line), 0).slice(1, 5)]).toEqual([45, -2.5, 95, 22.5]);
  expect(commands(ui.at(100), DrawOp.Line)).toHaveLength(0);
});

test('a translated replay supplies the last scroll position to a later exit', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const handle = createScrollHandle();
  const scene = (show: boolean) => (
    <View scrollHandle={handle} style={{ width: 160, height: 120, overflow: 'scroll' }}>
      {show && item('row', { style: { width: 40, height: 20, top: 50, background: '#fff' } })}
      <View style={{ height: 400 }} />
    </View>
  );
  await ui.render(scene(true));
  expect(nth(commands(await ui.flush(() => handle.scrollTo(20)), DrawOp.Rect), 0)[2]).toBe(30);
  expect(nth(commands(await ui.render(scene(false)), DrawOp.Rect), 0)[2]).toBe(30);
  const half = nth(commands(ui.at(50), DrawOp.Rect), 0);
  expect(half[2]).toBe(30);
  expect(half[8]).toBeCloseTo(0.5);
});

test.for([30, 1.3])(
  'a keyed revival resumes a suspended transition at %s without slowing it down',
  async (pause, { onTestFinished }) => {
    const ui = createMotionHarness();
    onTestFinished(ui.destroy);
    const panel = (translateX: number) =>
      item('panel', { transition: timing, style: { translateX, width: 40, height: 20, background: '#fff' } });
    await ui.render(panel(0));
    await ui.render(panel(100));
    expect(nth(commands(ui.at(pause), DrawOp.Rect), 0)[1]).toBeCloseTo(pause);
    await ui.render(null);
    const before = nth(commands(ui.at(80.1), DrawOp.Rect), 0);
    expect(before[1]).toBeCloseTo(pause);
    expect(commands(await ui.render(panel(100)), DrawOp.Rect)[0]).toEqual(before);
    expect(nth(commands(ui.at(100.1), DrawOp.Rect), 0)[1]).toBeCloseTo(pause + 20);
    expect(nth(commands(ui.at(180.1), DrawOp.Rect), 0)[1]).toBe(100);
  },
);

test('edge slides use the relative line stroke extent, not its empty layout node', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  await ui.render(
    <View style={{ width: 100, height: 40 }}>
      <Line relative from={[0.8, 0.5]} to={[0.2, 0.5]} width={4} enter={{ edge: 'right', animation: timing }} />
    </View>,
  );
  expect([...nth(commands(ui.at(50), DrawOp.Line), 0).slice(1, 5)]).toEqual([112, 20, 52, 20]);
});

test('a revived keyed subtree resumes nested entry poses without restoring input ownership', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>(),
    first = vi.fn(),
    second = vi.fn();
  const scene = (press: () => void) => (
    <View key="card" exit={{ opacity: 0, animation: timing }}>
      <View>
        <View
          ref={ref}
          id="child"
          label="Child"
          onPress={press}
          enter={{ translateX: 80, animation: timing }}
          style={{ width: 40, height: 20, background: '#fff' }}
        />
      </View>
    </View>
  );
  await ui.render(scene(first));
  const previous = ref.current;
  expect(nth(commands(ui.at(50), DrawOp.Rect), 0)[1]).toBe(40);
  expect(ui.root.focus('child')).toBe(true);
  await ui.render(null);
  const held = nth(commands(ui.at(100), DrawOp.Rect), 0);
  expect(held[1]).toBe(40);
  expect(held[8]).toBe(0.5);
  expect(commands(await ui.render(scene(second)), DrawOp.Rect)[0]).toEqual(held);
  expect(ref.current).not.toBe(previous);
  expect(present(ref.current, 'mounted node').id).toBe(present(previous, 'previous').id);
  expect(ui.root.activateFocused()).toBe(false);
  expect(ui.root.focus('child')).toBe(true);
  expect(ui.root.activateFocused()).toBe(true);
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledOnce();
  expect(nth(commands(ui.at(150), DrawOp.Rect), 0)[1]).toBe(20);
  expect(nth(commands(ui.at(200), DrawOp.Rect), 0)[1]).toBe(0);
});

test('reordered descendant matches are scoped by host parent, wrapper type and complete key path', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const cell = (distance: number) => (
    <View
      key="inner"
      style={{ width: 20, height: 20, background: '#fff' }}
      enter={{ translateX: distance, animation: timing }}
    />
  );
  const A = ({ distance }: { distance: number }) => cell(distance);
  const B = ({ distance }: { distance: number }) => cell(distance);
  const scene = (next: boolean) => (
    <View key="card" exit={{ opacity: 0, animation: timing }}>
      {next
        ? [
            <View key="right">
              <A key="same" distance={60} />
            </View>,
            <View key="left">
              <A key="other" distance={100} />
              <B key="changed" distance={120} />
              <A key="same" distance={80} />
              <A key="new" distance={40} />
            </View>,
            <View key="fresh">
              <A key="same" distance={140} />
            </View>,
          ]
        : [
            <View key="left">
              <A key="same" distance={80} />
              <A key="changed" distance={20} />
              <A key="other" distance={100} />
              <A key="removed" distance={40} />
            </View>,
            <View key="right">
              <A key="same" distance={60} />
            </View>,
          ]}
    </View>
  );
  await ui.render(scene(false));
  expect(commands(ui.at(50), DrawOp.Rect).map((r) => r[1])).toEqual([40, 10, 50, 20, 30]);
  await ui.render(null);
  ui.at(100);
  expect(commands(await ui.render(scene(true)), DrawOp.Rect).map((r) => r[1])).toEqual([30, 50, 120, 40, 40, 140]);
  expect(commands(ui.at(200), DrawOp.Rect).map((r) => r[1])).toEqual([0, 0, 0, 0, 0, 0]);
});

test('revival transfers the interrupted descendant tween but keeps the new model target', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const panel = (translateX: number) => (
    <View key="card" exit={{ opacity: 0, animation: timing }}>
      <View key="child" transition={timing} style={{ translateX, width: 20, height: 20, background: '#fff' }} />
    </View>
  );
  await ui.render(panel(0));
  await ui.render(panel(100));
  expect(nth(commands(ui.at(30), DrawOp.Rect), 0)[1]).toBe(30);
  await ui.render(null);
  const before = nth(commands(ui.at(80), DrawOp.Rect), 0);
  expect(commands(await ui.render(panel(70)), DrawOp.Rect)[0]).toEqual(before);
  expect(nth(commands(ui.at(130), DrawOp.Rect), 0)[1]).toBe(50);
  expect(nth(commands(ui.at(180), DrawOp.Rect), 0)[1]).toBe(70);
});

test('a returning descendant leaves a cancelled timeline pose without resurrecting its clock', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  const scene = () => (
    <View key="card" exit={{ opacity: 0, animation: timing }}>
      <View key="child" ref={ref} style={{ width: 40, height: 20, background: '#fff' }} />
    </View>
  );
  await ui.render(scene());
  const action = createTimeline(animate(ref, { translateX: [0, 80], scale: [1, 2] }, timing));
  action.seek(50);
  const sample = nth(commands(ui.at(0), DrawOp.Rect), 0);
  expect([...sample.slice(1, 5)]).toEqual([30, -5, 60, 30]);
  await ui.render(null);
  expect(await action.finished).toBe(false);
  const before = nth(commands(ui.at(50), DrawOp.Rect), 0);
  expect(commands(await ui.render(scene()), DrawOp.Rect)[0]).toEqual(before);
  expect([...nth(commands(ui.at(100), DrawOp.Rect), 0).slice(1, 5)]).toEqual([15, -2.5, 50, 25]);
  expect([...nth(commands(ui.at(150), DrawOp.Rect), 0).slice(1, 5)]).toEqual([0, 0, 40, 20]);
});

test('a retiring wrapper sharing a slot with its replacement cannot mask that replacement', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const box = { width: 20, height: 20, background: '#fff' };
  const Old = () => <View exit={{ opacity: 0, animation: timing }} style={box} />;
  const Current = () => <View enter={{ translateX: 80, animation: timing }} style={box} />;
  const scene = (Child: typeof Old) => (
    <View key="card" exit={{ opacity: 0, animation: timing }}>
      <Child key="item" />
    </View>
  );
  await ui.render(scene(Old));
  await ui.render(scene(Current));
  ui.at(50);
  await ui.render(null);
  ui.at(70);
  expect(commands(await ui.render(scene(Current)), DrawOp.Rect).map((r) => r[1])).toEqual([40]);
});

test.for(['hover', 'press'] as const)(
  'a revived descendant recovers its sampled %s pose without its old interaction',
  async (state, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const scene = (translateX: number) => (
      <View key="parent" exit={{ opacity: 0, animation: timing }}>
        <View
          key="child"
          onPress={() => {}}
          style={{ width: 100, height: 40, background: '#f00', translateX }}
          hoverStyle={state === 'hover' ? { translateX: 40 } : undefined}
          pressStyle={state === 'press' ? { translateX: 40 } : undefined}
        />
      </View>
    );
    await ui.render(scene(0));
    const pointer = { pointerId: 1, pointerType: 'mouse', x: 50, y: 10, button: 0 } as const;
    ui.host.dispatch({ type: state === 'hover' ? 'pointermove' : 'pointerdown', ...pointer });
    ui.at(0);
    expect(nth(commands(ui.at(500), DrawOp.Rect), 0)[1]).toBe(40);
    await ui.render(null);
    ui.host.dispatch({ type: 'pointerup', ...pointer, x: 250 });
    ui.host.dispatch({ type: 'pointermove', ...pointer, x: 250 });
    const held = nth(commands(ui.at(550), DrawOp.Rect), 0);
    expect(held[1]).toBe(40);
    expect(commands(await ui.render(scene(10)), DrawOp.Rect)[0]).toEqual(held);
    expect(nth(commands(ui.at(600), DrawOp.Rect), 0)[1]).toBe(25);
    expect(nth(commands(ui.at(650), DrawOp.Rect), 0)[1]).toBe(10);
  },
);

test.for([false, true])(
  'a revived timeline background returns to the replacement model (nested: %s)',
  async (nested, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const ref = createRef<NodeHandle>();
    const exit = { opacity: 0, animation: timing };
    const scene = (background: string) => {
      const target = (
        <View key="tile" ref={ref} exit={nested ? undefined : exit} style={{ width: 40, height: 20, background }} />
      );
      return nested ? (
        <View key="parent" exit={exit}>
          {target}
        </View>
      ) : (
        target
      );
    };
    await ui.render(scene('#ff0000'));
    const action = createTimeline(animate(ref, { background: '#0000ff' }, timing));
    action.seek(50);
    const color = (frame: ReturnType<typeof ui.at>) => [...nth(commands(frame, DrawOp.Rect), 0).slice(5, 9)];
    expect(color(ui.at(0))).toEqual([0.5, 0, 0.5, 1]);
    await ui.render(null);
    expect(await action.finished).toBe(false);
    const held = color(ui.at(50));
    expect(held).toEqual([0.25, 0, 0.25, 0.5]);
    expect(color(await ui.render(scene('#00ff00')))).toEqual(held);
    expect(color(ui.at(100))).toEqual([0.1875, 0.375, 0.1875, 0.75]);
    expect(color(ui.at(150))).toEqual([0, 1, 0, 1]);
    expect(color(await ui.render(scene('#ffff00')))).toEqual([1, 1, 0, 1]);
  },
);

test('a cancelled host color can retire again while recovering without advancing behind the exit', async ({
  onTestFinished,
}) => {
  const { clock, renderer, root } = timelineRoot(true, 1);
  onTestFinished(root.destroy);
  const ref = createRef<NodeHandle>();
  const layers = new LayerSnapshots();
  const scene = (
    <View
      key="card"
      ref={ref}
      layer
      exit={{ translateX: 40, animation: timing, reducedMotion: 'keep' }}
      style={{ width: 40, height: 20, background: '#ff0000' }}
    />
  );
  const frame = () => {
    root.frame();
    layers.read(renderer.frame);
  };
  const show = async (visible: boolean) => {
    root.render(visible ? scene : null);
    await vi.waitFor(() => expect(Boolean(ref.current)).toBe(visible), { interval: 2 });
    frame();
  };
  await show(true);
  const id = present(ref.current, 'mounted node').id;
  const action = createTimeline(animate(ref, { background: '#0000ff' }, timing));
  action.play();
  frame();
  expect(renderer.frame.timelines?.map((c) => c.type)).toEqual(['create', 'play']);
  clock.set(50);
  await show(false);
  expect(await action.finished).toBe(false);
  expect(renderer.frame.timelines?.map((c) => c.type)).toEqual(['cancel']);
  clock.set(75);
  frame();
  expect(layers.layer(id)?.color).toEqual([0.5, 0, 0.5, 1]);
  root.setReducedMotion(true);
  await show(true);
  expect(layers.layer(id)?.color).toEqual([0.5, 0, 0.5, 1]);
  clock.set(125);
  frame();
  expect(layers.layer(id)?.color).toEqual([0.75, 0, 0.25, 1]);
  await show(false);
  clock.set(150);
  frame();
  await show(true);
  expect(layers.layer(id)?.color).toEqual([0.75, 0, 0.25, 1]);
  clock.set(200);
  frame();
  expect(layers.layer(id)?.color).toEqual([1, 0, 0, 1]);
  expect(renderer.frame.timelines).toBeUndefined();
});

test('the recovery of a cancelled background always settles on the live color, including autoreverse', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  const scene = (
    <View
      key="card"
      ref={ref}
      exit={{ translateX: 40, animation: { ...timing, repeat: 1, autoreverse: true } }}
      style={{ width: 40, height: 20, background: '#f00' }}
    />
  );
  await ui.render(scene);
  const action = createTimeline(animate(ref, { background: '#0000ff' }, timing));
  action.seek(50);
  ui.at(0);
  await ui.render(null);
  ui.at(50);
  await ui.render(scene);
  const color = (ms: number) => [...nth(commands(ui.at(ms), DrawOp.Rect), 0).slice(5, 9)];
  expect(color(100)).toEqual([0.75, 0, 0.25, 1]);
  expect(color(250)).toEqual([1, 0, 0, 1]);
});

test.for([false, true])(
  'an absent replacement fill recovers toward transparent under a new hover (%s)',
  async (hover, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const ref = createRef<NodeHandle>();
    const scene = (initial: boolean) => (
      <View
        key="card"
        ref={ref}
        exit={{ translateX: 10, animation: timing }}
        onPress={() => {}}
        hoverStyle={hover && !initial ? { background: '#00ff00' } : undefined}
        style={{ width: 40, height: 20, background: initial ? '#ff0000' : undefined }}
      />
    );
    await ui.render(scene(true));
    const action = createTimeline(animate(ref, { background: '#0000ff' }, timing));
    action.seek(50);
    ui.at(0);
    await ui.render(null);
    const held = nth(commands(ui.at(50), DrawOp.Rect), 0);
    expect(commands(await ui.render(scene(false)), DrawOp.Rect)[0]).toEqual(held);
    if (hover) ui.host.dispatch({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x: 20, y: 10 });
    ui.at(50);
    const half = nth(commands(ui.at(100), DrawOp.Rect), 0);
    const green = nth(half, 6);
    if (hover) expect(green).toBeCloseTo(0.5, 1);
    else expect(green).toBe(0);
    expect(half[5]).toBeCloseTo(0.25 * (1 - green));
    expect(half[7]).toBeCloseTo(0.25 * (1 - green));
    expect(half[8]).toBeCloseTo(0.5 * (1 - green) + green);
    const end = commands(ui.at(600), DrawOp.Rect)[0];
    if (hover) expect([...present(end, 'end').slice(5, 9)]).toEqual([0, 1, 0, 1]);
    else expect(end?.[8] ?? 0).toBe(0);
  },
);

test.for([false, true])(
  'hook disposal preserves the presentation until the exit is painted (host: %s)',
  async (hosted, { onTestFinished }) => {
    const { clock, renderer, root } = timelineRoot(hosted, 1);
    onTestFinished(root.destroy);
    const ref = createRef<NodeHandle>();
    const onFinished = vi.fn();
    let finished!: Promise<boolean>;
    function Scene() {
      const handle = useTimeline(() => animate(ref, { translateX: [0, 80], background: '#0000ff' }, timing), [], {
        active: true,
        onFinished,
      });
      useLayoutEffect(() => {
        finished = handle.finished;
      }, [handle]);
      return (
        <View
          ref={ref}
          exit={{ opacity: 0, animation: timing }}
          style={{ width: 40, height: 20, background: '#f00' }}
        />
      );
    }
    root.render(<Scene />);
    await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
    root.frame();
    clock.set(50);
    if (!hosted) root.frame();
    root.render(null);
    await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
    expect(await finished).toBe(false);
    root.frame();
    if (hosted) expect(renderer.frame.timelines?.map((command) => command.type)).toEqual(['cancel']);
    const rect = () => nth(commands(renderer.frame, DrawOp.Rect), 0);
    expect(rect()[1]).toBe(40);
    expect([...rect().slice(5, 9)]).toEqual([0.5, 0, 0.5, 1]);
    clock.set(100);
    root.frame();
    expect([...rect().slice(5, 9)]).toEqual([0.25, 0, 0.25, 0.5]);
    clock.set(150);
    root.frame();
    expect(commands(renderer.frame, DrawOp.Rect)).toHaveLength(0);
    expect(onFinished).not.toHaveBeenCalled();
  },
);

test.for(['hover', 'press'] as const)(
  'revives the sampled %s background without restoring interaction ownership',
  async (state, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const nested = state === 'press';
    const scene = (background?: string) => {
      const exit = { opacity: 0, animation: timing };
      const tile = (
        <View
          key="tile"
          onPress={() => {}}
          exit={nested ? undefined : exit}
          hoverStyle={state === 'hover' ? { background: '#00f' } : undefined}
          pressStyle={state === 'press' ? { background: '#00f' } : undefined}
          style={{ width: 100, height: 50, background }}
        />
      );
      return nested ? (
        <View key="parent" exit={exit}>
          {tile}
        </View>
      ) : (
        tile
      );
    };
    const color = (frame: ReturnType<typeof ui.at>) => [...nth(commands(frame, DrawOp.Rect), 0).slice(5, 9)];
    const pointer = { pointerId: 1, pointerType: 'mouse', x: 10, y: 10, button: 0 } as const;
    await ui.render(scene('#f00'));
    ui.host.dispatch({ type: nested ? 'pointerdown' : 'pointermove', ...pointer });
    ui.at(0);
    expect(color(ui.at(500))).toEqual([0, 0, 1, 1]);
    await ui.render(null);
    ui.host.dispatch({ type: 'pointerup', ...pointer, x: 250 });
    ui.host.dispatch({ type: 'pointermove', ...pointer, x: 250 });
    const held = color(ui.at(550));
    expect(held).toEqual([0, 0, 0.5, 0.5]);
    const returning = scene(nested ? undefined : '#f00');
    expect(color(await ui.render(returning))).toEqual(held);
    expect(color(ui.at(600))).toEqual(nested ? [0, 0, 0.375, 0.375] : [0.375, 0, 0.375, 0.75]);
    await ui.render(null);
    const again = color(ui.at(650));
    expect(color(await ui.render(returning))).toEqual(again);
    const final = commands(ui.at(800), DrawOp.Rect)[0];
    if (nested) expect(final?.[8] ?? 0).toBe(0);
    else expect([...present(final, 'final').slice(5, 9)]).toEqual([1, 0, 0, 1]);
  },
);

test('a painted cancellation cannot leak back into a later exit', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  await ui.render(
    <View ref={ref} exit={{ opacity: 0, animation: timing }} style={{ width: 40, height: 20, background: '#f00' }} />,
  );
  const action = createTimeline(animate(ref, { background: '#0000ff', translateX: [0, 80] }, timing));
  action.seek(50);
  expect(nth(commands(ui.at(0), DrawOp.Rect), 0)[1]).toBe(40);
  action.cancel();
  expect(nth(commands(ui.at(1), DrawOp.Rect), 0)[1]).toBe(0);
  await ui.render(null);
  const held = nth(commands(ui.at(51), DrawOp.Rect), 0);
  expect(held[1]).toBe(0);
  expect([...held.slice(5, 9)]).toEqual([0.5, 0, 0, 0.5]);
});

test('a partially blended translucent fill is sampled before inherited opacity', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const scene = (
    <View style={{ opacity: 0.5 }} key="outer" exit={{ translateX: 12, animation: timing }}>
      <View
        style={{ width: 100, height: 40, background: '#ff000080' }}
        hoverStyle={{ background: '#0000ff40' }}
        onPress={() => {}}
      />
    </View>
  );
  await ui.render(scene);
  ui.host.dispatch({ type: 'pointermove', pointerType: 'mouse', pointerId: 1, x: 10, y: 10 });
  ui.at(0);
  const before = nth(commands(ui.at(50), DrawOp.Rect), 0).slice(5, 9);
  expect(before[0]).toBeGreaterThan(0);
  expect(before[2]).toBeGreaterThan(0);
  await ui.render(null);
  ui.host.dispatch({ type: 'pointermove', pointerType: 'mouse', pointerId: 1, x: 250, y: 10 });
  expect(nth(commands(ui.at(100), DrawOp.Rect), 0).slice(5, 9)).toEqual(before);
  expect(nth(commands(await ui.render(scene), DrawOp.Rect), 0).slice(5, 9)).toEqual(before);
  expect(nth(commands(ui.at(150), DrawOp.Rect), 0)[7]).toBeCloseTo(nth(before, 2) / 2);
  expect(nth(commands(ui.at(200), DrawOp.Rect), 0)[7]).toBe(0);
});

test('a revived child regains its in-flight asymmetric scale and pivot on an inline surface', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const scene = (hover: boolean) => (
    <View key="outer" exit={{ opacity: 0, animation: timing }}>
      <View
        key="item"
        onPress={() => {}}
        style={{ width: 50, height: 20, background: '#fff' }}
        hoverStyle={hover ? { scaleX: 4, anchorX: 0.25, anchorY: 1 } : undefined}
      />
    </View>
  );
  await ui.render(scene(true));
  const move = (x: number) => ui.host.dispatch({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x, y: 10 });
  move(10);
  ui.at(0);
  const rect = (frame: ReturnType<typeof ui.at>) => nth(commands(frame, DrawOp.Rect), 0);
  expect([...rect(ui.at(500)).slice(1, 5)]).toEqual([-12.5, -20, 100, 40]);
  await ui.render(null);
  move(250);
  const held = rect(ui.at(550));
  expect(rect(await ui.render(scene(false)))).toEqual(held);
  const half = rect(ui.at(600));
  expect(half[3]).toBeCloseTo(50 * Math.sqrt(2.5));
  expect(half[1]).toBeCloseTo((50 - nth(half, 3)) * 0.375);
  expect(half[2]).toBeCloseTo((20 - nth(half, 4)) * 0.75);
  await ui.render(null);
  const again = rect(ui.at(650));
  expect(again.slice(1, 5)).toEqual(half.slice(1, 5));
  expect(rect(await ui.render(scene(false)))).toEqual(again);
  expect([...rect(ui.at(750)).slice(1, 5)]).toEqual([0, 0, 50, 20]);
});

test('layer revival recovers pressed axes, rotation and both anchors into a new model', async ({ onTestFinished }) => {
  const { root, clock, renderer, host } = timelineRoot(false, 1);
  onTestFinished(root.destroy);
  const layers = new LayerSnapshots();
  const ref = createRef<NodeHandle>();
  const show = async (visible: boolean, initial = false) => {
    root.render(
      visible ? (
        <View
          key="layer"
          ref={ref}
          layer
          onPress={() => {}}
          exit={{ opacity: 0, animation: timing }}
          style={{
            width: 80,
            height: 60,
            background: '#fff',
            ...(!initial && { scaleX: 1.5, scaleY: 1.25, rotate: -0.5, anchorX: 1, anchorY: 0 }),
          }}
          pressStyle={initial ? { scaleX: 2, scaleY: 0.5, rotate: 0.75, anchorX: 0, anchorY: 1 } : undefined}
        />
      ) : null,
    );
    await vi.waitFor(() => expect(!!ref.current).toBe(visible), { interval: 2 });
    root.frame();
    layers.read(renderer.frame);
  };
  await show(true, true);
  const id = present(ref.current, 'mounted node').id;
  const pointer = { pointerId: 1, pointerType: 'mouse', x: 15, y: 10, button: 0 } as const;
  host.dispatch({ type: 'pointerdown', ...pointer });
  const sample = (ms: number) => {
    clock.set(ms);
    root.frame();
    layers.read(renderer.frame);
    return layers.layer(id);
  };
  sample(0);
  const pressed = { scaleX: 2, scaleY: 0.5, rotation: 0.75, anchorX: 0, anchorY: 1 };
  expect(sample(500)).toMatchObject(pressed);
  await show(false);
  host.dispatch({ type: 'pointerup', ...pointer, x: 250 });
  expect(sample(550)).toMatchObject({ ...pressed, opacity: 0.5 });
  await show(true);
  expect(layers.layer(id)).toMatchObject({ ...pressed, opacity: 0.5 });
  expect(sample(600)).toMatchObject({ scaleX: 1.75, scaleY: 0.875, rotation: 0.125, anchorX: 0.5, anchorY: 0.5 });
  expect(sample(650)).toMatchObject({ scaleX: 1.5, scaleY: 1.25, rotation: -0.5, anchorX: 1, anchorY: 0 });
});

test('interrupted affine model transitions resume without being eased twice', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const card = (factor: number) => (
    <View
      key="item"
      style={{ width: 50, height: 20, background: '#fff', scaleX: factor, scaleY: factor, anchorX: 0 }}
      transition={timing}
      exit={{ opacity: 0, animation: timing }}
    />
  );
  await ui.render(card(1));
  await ui.render(card(3));
  const width = (frame: ReturnType<typeof ui.at>) => nth(commands(frame, DrawOp.Rect), 0)[3];
  expect(width(ui.at(25))).toBe(75);
  await ui.render(null);
  expect(width(ui.at(75))).toBe(75);
  expect(width(await ui.render(card(3)))).toBe(75);
  expect(width(ui.at(100))).toBe(100);
  expect(width(ui.at(150))).toBe(150);
});

test.for(['border', 'text', 'image'] as const)(
  'revives sampled %s colors before easing off the retired interaction',
  async (kind, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true, blankImages: true });
    onTestFinished(ui.destroy);
    const src = ui.root.createImage(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const size = { width: 50, height: 40 };
    const action = { onPress: () => {} };
    const op = kind === 'border' ? DrawOp.Ring : kind === 'text' ? DrawOp.Glyph : DrawOp.Image;
    const scene = (original: boolean) => (
      <View key="parent" exit={{ opacity: 0, animation: timing }}>
        {kind === 'border' ? (
          <View
            {...action}
            style={{ ...size, borderColor: original ? '#f00' : undefined, borderWidth: 2 }}
            hoverStyle={original ? { borderColor: '#00f' } : undefined}
          />
        ) : kind === 'text' ? (
          <Text {...action} style={{ ...size, color: original ? '#f00' : '#0f0' }} hoverStyle={{ color: '#00f' }}>
            A
          </Text>
        ) : (
          <Image
            {...action}
            src={src}
            style={{ ...size, tint: original ? '#f00' : '#0f0' }}
            hoverStyle={{ tint: '#00f' }}
          />
        )}
      </View>
    );
    const color = (frame: ReturnType<typeof ui.at>) => [...nth(commands(frame, op), 0).slice(5, 9)];
    await ui.render(scene(true));
    const move = (x: number) => ui.host.dispatch({ type: 'pointermove', pointerId: 1, pointerType: 'mouse', x, y: 4 });
    move(4);
    ui.at(0);
    expect(color(ui.at(500))).toEqual([0, 0, 1, 1]);
    await ui.render(null);
    move(250);
    const held = color(ui.at(550));
    expect(held).toEqual([0, 0, 0.5, 0.5]);
    expect(color(await ui.render(scene(false)))).toEqual(held);
    expect(color(ui.at(600))).toEqual(kind === 'border' ? [0, 0, 0.375, 0.375] : [0, 0.375, 0.375, 0.75]);
    if (kind === 'border') expect(commands(ui.at(660), op)[0]?.[8] ?? 0).toBe(0);
    else expect(color(ui.at(660))).toEqual([0, 1, 0, 1]);
  },
);

test('a returning hover glow fades without reviving hover', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const tile = (
    <View
      key="a"
      onPress={() => {}}
      exit={{ opacity: 0, animation: timing }}
      hoverStyle={{ glow: { color: '#00f' } }}
      style={{ width: 60, height: 30 }}
    />
  );
  const glow = (frame: ReturnType<typeof ui.at>) => commands(frame, DrawOp.Glow)[0]?.[8] ?? 0;
  await ui.render(tile);
  const move = (x: number) => ui.host.dispatch({ type: 'pointermove', pointerType: 'mouse', pointerId: 1, x, y: 4 });
  move(5);
  ui.at(0);
  expect(glow(ui.at(500))).toBe(1);
  await ui.render(null);
  move(200);
  expect(glow(ui.at(550))).toBe(0.5);
  expect(glow(await ui.render(tile))).toBe(0.5);
  expect(glow(ui.at(600))).toBe(0.375);
  expect(glow(ui.at(650))).toBe(0);
});

test.for([true, false])(
  'an exit rebases its saved origin between inline and grouped parents (grouped first: %s)',
  async (grouped, { onTestFinished }) => {
    const { root, clock, renderer } = timelineRoot(false, 2);
    onTestFinished(root.destroy);
    const ref = createRef<NodeHandle>();
    const scene = (show: boolean) => (
      <View
        style={{ width: 80, height: 50, translateX: 12, translateY: 20, anchorX: show === grouped ? 0.5 : undefined }}
      >
        {show && (
          <View
            ref={ref}
            exit={{ opacity: 0, animation: timing }}
            style={{ width: 16, height: 8, left: 3, top: 4, translateX: 2, translateY: -1, background: '#fff' }}
          />
        )}
      </View>
    );
    root.render(scene(true));
    await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
    root.frame();
    const child = ref.current as HostNode;
    expect(child.abs).toMatchObject({ x: 17, y: 23 });
    root.render(scene(false));
    await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
    root.frame();
    clock.set(50);
    root.frame();
    const rect = nth(commands(renderer.frame, DrawOp.Rect), 0);
    expect([...rect.slice(1, 3)]).toEqual(grouped ? [34, 46] : [10, 6]);
    expect(rect[8]).toBeCloseTo(0.5);
    expect(child.abs).toMatchObject({ x: 17, y: 23 });
  },
);

test.for([false, true])(
  'a rebased exit follows its common moving layer across two grouping changes (explicit middle layer: %s)',
  async (layer, { onTestFinished }) => {
    const { root, clock } = timelineRoot(false, 2);
    onTestFinished(root.destroy);
    const ref = createRef<NodeHandle>();
    const outer = createRef<NodeHandle>();
    const show = async (step: number) => {
      root.render(
        <View layer={step === 2}>
          <View
            ref={outer}
            style={{
              width: 200,
              height: 150,
              rotate: 0.37,
              scaleX: 1.2,
              scaleY: 0.85,
              translateX: step * 17,
              translateY: step * 13,
            }}
          >
            <View
              layer={layer}
              style={{
                width: 90,
                height: 70,
                left: 18,
                top: 39,
                translateX: 6,
                scale: 1.5,
                anchorX: step === 1 ? 0.5 : undefined,
              }}
            >
              <View style={{ width: 55, height: 50, left: 14, top: 7 }}>
                {step === 0 && (
                  <View
                    ref={ref}
                    layer
                    exit={{ opacity: 0, animation: timing }}
                    style={{ width: 12, height: 9, left: 9, top: 10, background: '#fff' }}
                  />
                )}
              </View>
            </View>
          </View>
        </View>,
      );
      await vi.waitFor(() => expect((outer.current as HostNode | null)?.props.style?.translateX).toBe(step * 17), {
        interval: 2,
      });
      root.frame();
    };
    await show(0);
    const node = ref.current as HostNode;
    const before = { ...node.abs };
    for (const step of [1, 2, 3]) {
      clock.set(20 * step);
      await show(step);
      expect(node.abs.x).toBeCloseTo(before.x + 17 * step);
      expect(node.abs.y).toBeCloseTo(before.y + 13 * step);
      expect(node.abs.w).toBeCloseTo(before.w);
      expect(node.abs.h).toBeCloseTo(before.h);
    }
  },
);

test.for([true, false])(
  'an exiting child keeps its delegated ancestor sample (cancel first: %s)',
  async (cancelFirst, { onTestFinished }) => {
    const { root, clock, renderer } = timelineRoot(true, 2);
    onTestFinished(root.destroy);
    const parent = createRef<NodeHandle>(),
      child = createRef<NodeHandle>();
    const scene = (show: boolean) => (
      <View ref={parent} style={{ width: 100, height: 80, translateX: show ? 0 : 40 }}>
        {show && (
          <View
            ref={child}
            exit={{ opacity: 0, animation: timing }}
            style={{ width: 20, height: 10, background: '#fff' }}
          />
        )}
      </View>
    );
    root.render(scene(true));
    await vi.waitFor(() => expect(child.current).not.toBeNull(), { interval: 2 });
    root.frame();
    const action = createTimeline(animate(parent, { translateX: [0, 80] }, timing));
    action.play();
    root.frame();
    expect(renderer.frame.timelines?.map((c) => c.type)).toEqual(['create', 'play']);
    clock.set(50);
    if (cancelFirst) action.cancel();
    root.render(scene(false));
    await vi.waitFor(() => expect(child.current).toBeNull(), { interval: 2 });
    if (!cancelFirst) action.cancel();
    clock.set(75);
    root.frame();
    expect(nth(commands(renderer.frame, DrawOp.Rect), 0)[1]).toBeCloseTo(80);
    clock.set(125);
    root.frame();
    const rect = nth(commands(renderer.frame, DrawOp.Rect), 0);
    expect([rect[1], rect[8]]).toEqual([80, 0.5]);
  },
);

test('a relative line freezes its painted basis for exit geometry and edge distance', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const scene = (show: boolean) => (
    <View style={{ left: 10, top: 20, width: show ? 100 : 200, height: show ? 40 : 80 }}>
      {show && <Line relative from={[0, 0]} to={[1, 1]} width={4} exit={{ edge: 'right', animation: timing }} />}
    </View>
  );
  const line = (frame: ReturnType<typeof ui.at>) => [...nth(commands(frame, DrawOp.Line), 0).slice(1, 5)];
  expect(line(await ui.render(scene(true)))).toEqual([10, 20, 110, 60]);
  expect(line(await ui.render(scene(false)))).toEqual([10, 20, 110, 60]);
  expect(line(ui.at(50))).toEqual([62, 20, 162, 60]);
});

test('does not delegate absolute layer units below an inline recovering parent', async ({ onTestFinished }) => {
  const { root, clock, renderer } = timelineRoot(true, 1);
  onTestFinished(root.destroy);
  const child = createRef<NodeHandle>();
  const scene = (exits: boolean) => (
    <View key="parent" style={{ width: 120, height: 80 }} exit={exits ? { scale: 0, animation: timing } : undefined}>
      <View ref={child} style={{ width: 40, height: 40, background: '#fff' }} />
    </View>
  );
  root.render(scene(true));
  await vi.waitFor(() => expect(child.current).not.toBeNull(), { interval: 2 });
  root.frame();
  root.render(null);
  await vi.waitFor(() => expect(child.current).toBeNull(), { interval: 2 });
  root.frame();
  clock.set(50);
  root.frame();
  root.render(scene(false));
  await vi.waitFor(() => expect(child.current).not.toBeNull(), { interval: 2 });
  createTimeline(animate(child, { translateX: [0, 80] }, timing)).play();
  root.frame();
  expect(renderer.frame.timelines).toBeUndefined();
  clock.set(100);
  root.frame();
  expect((child.current as HostNode).abs.x).toBeCloseTo(45);
});

test('nested departing layers project independent withdrawal samples in their original pivot spaces', async ({
  onTestFinished,
}) => {
  const { root, clock, renderer } = timelineRoot(true, 2);
  onTestFinished(root.destroy);
  const outer = createRef<NodeHandle>(),
    inner = createRef<NodeHandle>(),
    child = createRef<NodeHandle>();
  const scene = (show: boolean) => (
    <View ref={outer} style={{ width: 100, height: 80, scale: show ? 1 : 1.5, translateX: show ? 0 : 40 }}>
      <View ref={inner} style={{ left: 20, top: 20, width: 40, height: 30, translateY: show ? 0 : 10 }}>
        {show && (
          <View
            ref={child}
            exit={{ opacity: 0, animation: timing }}
            style={{ width: 12, height: 8, left: 4, top: 2, background: '#fff' }}
          />
        )}
      </View>
    </View>
  );
  root.render(scene(true));
  await vi.waitFor(() => expect(child.current).not.toBeNull(), { interval: 2 });
  root.frame();
  const a = createTimeline(animate(outer, { translateX: [0, 80], scale: [1, 2] }, timing));
  const b = createTimeline(animate(inner, { translateY: [0, 40] }, timing));
  a.play();
  b.play();
  root.frame();
  expect(renderer.frame.timelines?.length).toBe(4);
  clock.set(25);
  b.cancel();
  clock.set(50);
  a.cancel();
  root.render(scene(false));
  await vi.waitFor(() => expect(child.current).toBeNull(), { interval: 2 });
  clock.set(75);
  root.frame();
  expect([...nth(commands(renderer.frame, DrawOp.Rect), 0).slice(1, 5)]).toEqual([102, 56, 36, 24]);
});

test.for(['opacity', 'scale', 'display'] as const)(
  'a child hidden by parent %s cannot reappear from a stale snapshot',
  async (key, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const scene = (hidden: boolean, show: boolean) => (
      <View
        style={{
          width: 140,
          height: 60,
          ...(hidden ? (key === 'display' ? { display: 'none' as const } : { [key]: 0 }) : {}),
        }}
      >
        <View>{show && item()}</View>
      </View>
    );
    expect(commands(await ui.render(scene(false, true)), DrawOp.Rect)).toHaveLength(1);
    expect(commands(await ui.render(scene(true, true)), DrawOp.Rect)).toHaveLength(0);
    expect(commands(await ui.render(scene(false, false)), DrawOp.Rect)).toHaveLength(0);
    expect(commands(ui.at(50), DrawOp.Rect)).toHaveLength(0);
  },
);

test('an inline exit keeps its painted parent scale together with its saved origin', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const scene = (show: boolean) => (
    <View style={{ width: 100, height: 80, scale: show ? 1 : 2 }}>
      {show && item('box', { style: { left: 10, top: 12, width: 20, height: 12, background: '#fff' } })}
    </View>
  );
  await ui.render(scene(true));
  await ui.render(scene(false));
  expect([...nth(commands(ui.at(50), DrawOp.Rect), 0).slice(1, 5)]).toEqual([10, 12, 20, 12]);
});

test('a delegated ancestor can reveal children from a collapsed model scale', async ({ onTestFinished }) => {
  const { root, renderer } = timelineRoot(true, 1);
  onTestFinished(root.destroy);
  const parent = createRef<NodeHandle>();
  root.render(
    <View ref={parent} style={{ width: 100, height: 80, scale: 0 }}>
      {item()}
    </View>,
  );
  await vi.waitFor(() => expect(parent.current).not.toBeNull(), { interval: 2 });
  root.frame();
  createTimeline(animate(parent, { scale: [0, 1] }, timing)).play();
  root.frame();
  expect(renderer.frame.timelines?.length).toBe(2);
  expect(commands(renderer.frame, DrawOp.Rect)).toHaveLength(1);
});

test('a virtual window rebase changes the live origin but only scroll movement carries the exit', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const scroll = createScrollHandle();
  const base = 40_000_000;
  const scene = (show: boolean) => (
    <View
      style={{ overflow: 'scroll', width: 150, height: 120 }}
      scrollContent={{ height: base + 1000, origin: base + (show ? 0 : 100) }}
      scrollHandle={scroll}
    >
      {show && item('row', { style: { top: 85, width: 40, height: 20, background: '#fff' } })}
    </View>
  );
  const y = (frame: ReturnType<typeof ui.at>) => nth(commands(frame, DrawOp.Rect), 0)[2];
  scroll.scrollTo(base + 10);
  expect(y(await ui.render(scene(true)))).toBe(75);
  scroll.scrollTo(base + 30);
  expect(y(await ui.render(scene(false)))).toBe(55);
  expect(y(await ui.flush(() => scroll.scrollTo(base + 40)))).toBe(45);
  expect(y(ui.at(50))).toBe(45);
});

test('clamping a shortened extent carries the outgoing row by the accepted offset', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const scroll = createScrollHandle();
  const scene = (show: boolean) => (
    <View style={{ overflow: 'scroll', width: 150, height: 100 }} scrollHandle={scroll}>
      {show && item('row', { style: { top: 80, width: 40, height: 15, background: '#fff' } })}
      <View style={{ height: show ? 250 : 120 }} />
    </View>
  );
  await ui.render(scene(true));
  await ui.flush(() => scroll.scrollTo(50));
  const y = (frame: ReturnType<typeof ui.at>) => nth(commands(frame, DrawOp.Rect), 0)[2];
  expect(y(ui.at(0))).toBe(30);
  expect(y(await ui.render(scene(false)))).toBe(60);
  expect(scroll.getSnapshot().offset).toBe(20);
  expect(y(ui.at(50))).toBe(60);
});

test('a horizontal region carries an exiting child sideways', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const scroll = createScrollHandle();
  const scene = (show: boolean) => (
    <View style={{ overflow: 'scroll', width: 100, height: 100 }} scrollAxis="horizontal" scrollHandle={scroll}>
      {show && item('card', { style: { left: 80, width: 15, height: 40, background: '#fff' } })}
      <View style={{ width: 250, height: 100 }} />
    </View>
  );
  const at = (frame: ReturnType<typeof ui.at>) => Array.from(nth(commands(frame, DrawOp.Rect), 0).slice(1, 3));
  await ui.render(scene(true));
  await ui.flush(() => scroll.scrollTo(50));
  expect(at(ui.at(0))).toEqual([30, 0]);
  expect(at(await ui.render(scene(false)))).toEqual([30, 0]);
  expect(at(await ui.flush(() => scroll.scrollTo(70)))).toEqual([10, 0]);
});

test('an exiting horizontal region keeps its content where it was', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const scroll = createScrollHandle();
  const region = (
    <View
      style={{ overflow: 'scroll', width: 100, height: 100 }}
      scrollAxis="horizontal"
      scrollHandle={scroll}
      exit={{ opacity: 0, animation: timing }}
    >
      <View style={{ width: 250, height: 40, background: '#fff' }} />
    </View>
  );
  await ui.render(<View>{region}</View>);
  await ui.flush(() => scroll.scrollTo(50));
  const at = (frame: ReturnType<typeof ui.at>) => Array.from(nth(commands(frame, DrawOp.Rect), 0).slice(1, 3));
  expect(at(ui.at(0))).toEqual([-50, 0]);
  expect(at(await ui.render(<View />))).toEqual([-50, 0]);
  expect(at(ui.at(50))).toEqual([-50, 0]);
});
