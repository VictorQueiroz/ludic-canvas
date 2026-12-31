import { StrictMode, useLayoutEffect, createRef, useState } from 'react';
import { expect, test, vi, onTestFinished } from 'vitest';
import {
  createHeadlessHost,
  defaultPlatformMotion,
  createPortableUI,
  createTimeline,
  animate,
  CommandRenderer,
  FontBook,
  LayerTimelinePlayer,
  LayerValuePlayer,
  ManualClock,
  View,
  ScrollArea,
  useAnimatedValue,
  type DrawFrame,
  type NodeHandle,
} from '../../src/core.ts';
import { AnimationInterrupted, type AnimatedValueCommand } from '../../src/motion/index.ts';
import { FixedLayout } from '../support/fixed-layout.ts';
import { present as required } from '../../src/present.ts';
import { nth } from '../support/narrow.ts';

function fixture(transforms = true) {
  const clock = new ManualClock();
  const host = createHeadlessHost({ width: 240, height: 160, scale: 2 }, { clock });
  if (transforms) host.presentedTransforms = () => undefined;
  const values = new LayerValuePlayer(),
    player = new LayerTimelinePlayer(values);
  host.presentedValues = () => values.snapshot();
  const log: AnimatedValueCommand[] = [],
    frames: DrawFrame[] = [];
  let reject = false;
  const renderer = new CommandRenderer(
    (frame) => {
      if (reject) throw new Error('Rejected bindings');
      player.submit(frame);
      frames.push({ ...frame, commands: frame.commands.slice() });
    },
    {
      version: 2,
      values: (batch) => {
        values.apply(batch, clock.now());
        log.push(...batch);
      },
    },
  );
  const ui = createPortableUI({ host, layout: new FixedLayout(), renderer, fonts: new FontBook(), retainFrame: true });
  const present = (time: number, offsets?: ReadonlyMap<number, number>) => {
    clock.set(time);
    const frame = required(player.sample(time, offsets), 'sampled frame');
    for (const event of values.takeEvents()) required(ui.animatedValueEvent, 'animatedValueEvent')(event);
    return frame.commands;
  };
  return {
    ui,
    host,
    frames,
    log,
    present,
    clock,
    reject: (value: boolean) => {
      reject = value;
    },
  };
}
const linear = { type: 'timing', duration: 100, curve: 'linear' } as const;
const style = { width: 40, height: 20, background: '#fff' };

test('delegates transforms at device scale and resolves the mirror from host events while frames are retained', async () => {
  const { ui, frames, log, present } = fixture();
  let x!: ReturnType<typeof useAnimatedValue>;
  const ref = createRef<NodeHandle>();
  function Control() {
    x = useAnimatedValue(0);
    return (
      <View ref={ref} style={{ ...style, translateX: x, opacity: x.linear(-0.01, 1), scaleX: x.linear(0.01, 1) }} />
    );
  }
  ui.render(
    <StrictMode>
      <Control />
    </StrictMode>,
  );
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  expect(log.map((c) => c.op)).toEqual(['create', 'derive', 'derive']);
  expect(frames[0]?.bindings).toHaveLength(3);
  const pending = x.animateTo(100, linear);
  expect(present(50).slice(8, 12)).toEqual(new Float32Array([0.5, 100, 0, 1.5]));
  expect(ui.frame().drawCalls).toBe(0);
  present(100);
  await expect(pending).resolves.toEqual({ value: 100, velocity: 0 });
  expect(x.value).toBe(100);
  expect(frames).toHaveLength(1);
  ui.destroy();
  expect(log.filter((c) => c.op === 'destroy')).toHaveLength(3);
});

test('reads a scroll region on the host before its first sibling, keeping zero-opacity layers drawable', async () => {
  const { ui, frames, present } = fixture();
  const ref = createRef<NodeHandle>();
  function Panel() {
    const y = useAnimatedValue(0);
    return (
      <View>
        <View ref={ref} style={{ ...style, opacity: y.linear(0.01) }} />
        <ScrollArea label="Rows" style={{ width: 80, height: 20 }} scrollValue={y}>
          <View style={{ height: 200 }} />
        </ScrollArea>
      </View>
    );
  }
  ui.render(<Panel />);
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  const link = nth(frames, 0).bindings?.find((b) => 'scrollRegion' in b);
  expect(link).toBeDefined();
  expect(present(0)[8]).toBe(0);
  expect(present(30, new Map([[required(link, 'link').scrollRegion, 50]]))[8]).toBe(0.5);
  ui.destroy();
});

test('without transform readback even a value-capable renderer stays on the local clock', async () => {
  const { ui, log, frames, clock } = fixture(false);
  let x!: ReturnType<typeof useAnimatedValue>;
  const ref = createRef<NodeHandle>();
  function Control() {
    x = useAnimatedValue(0);
    return <View ref={ref} style={{ ...style, translateX: x }} />;
  }
  ui.render(<Control />);
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  const moving = x.animateTo(100, linear);
  clock.set(50);
  ui.frame();
  expect(frames.at(-1)?.commands[2]).toBe(100);
  expect(log).toHaveLength(0);
  expect(ui.animatedValueEvent).toBeUndefined();
  ui.destroy();
  await expect(moving).rejects.toBeInstanceOf(AnimationInterrupted);
});

test('a locally sampled timeline owns its channel until cancellation even with a host value clock', async () => {
  const { ui, present } = fixture();
  let x!: ReturnType<typeof useAnimatedValue>;
  const ref = createRef<NodeHandle>();
  function Control() {
    x = useAnimatedValue(10);
    return <View ref={ref} style={{ ...style, translateX: x, translateY: x }} />;
  }
  ui.render(<Control />);
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  const handle = createTimeline(animate(ref, { translateX: 50 }, linear));
  handle.seek(50);
  ui.frame();
  x.snapTo(12);
  expect([...present(0).slice(9, 11)]).toEqual([60, 24]);
  handle.cancel();
  ui.frame();
  expect([...present(0).slice(9, 11)]).toEqual([24, 24]);
  ui.destroy();
});

test('reclaim only expressions omitted from the last accepted frame, then restore a shared expression', async () => {
  const { ui, log, present } = fixture();
  let x!: ReturnType<typeof useAnimatedValue>;
  function Control({ visible, ref }: { visible: boolean; ref: React.RefObject<NodeHandle | null> }) {
    x = useAnimatedValue(1);
    const [shared] = useState(() => x.linear(2).linear(3));
    return <View ref={ref} style={{ ...style, translateX: visible ? shared : 0, translateY: visible ? shared : 0 }} />;
  }
  for (const visible of [true, false, true]) {
    const ref = createRef<NodeHandle>();
    ui.render(<Control visible={visible} ref={ref} />);
    await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
    ui.frame();
    if (visible) expect([...present(0).slice(9, 11)]).toEqual([12, 12]);
  }
  expect(log.map((c) => c.op)).toEqual(['create', 'derive', 'derive', 'destroy', 'destroy', 'derive', 'derive']);
  ui.destroy();
  expect(log.slice(-3).map((c) => c.op)).toEqual(['destroy', 'destroy', 'destroy']);
});

test('zero scale completes a delegated run and ignores the late snap interruption', async () => {
  const { ui, present, log } = fixture();
  let x!: ReturnType<typeof useAnimatedValue>;
  const ref = createRef<NodeHandle>();
  function Control() {
    x = useAnimatedValue(0);
    return <View ref={ref} style={{ ...style, translateX: x }} />;
  }
  ui.render(<Control />);
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  const pending = x.animateTo(100, linear);
  present(20);
  ui.setMotion({ ...defaultPlatformMotion, animationScale: 0 });
  ui.frame();
  expect(log.at(-1)?.op).toBe('snap');
  expect(present(30)[9]).toBe(200);
  await expect(pending).resolves.toEqual({ value: 100, velocity: 0 });
  expect(x.value).toBe(100);
  expect(x.isRunning).toBe(false);
  ui.destroy();
});

test('a bound axis overrides uniform scale without stealing the other axis', async () => {
  const { ui, present } = fixture();
  const ref = createRef<NodeHandle>();
  function Control() {
    const scale = useAnimatedValue(2);
    const horizontal = useAnimatedValue(3);
    return <View ref={ref} exit={{ opacity: 0, animation: linear }} style={{ ...style, scale, scaleX: horizontal }} />;
  }
  ui.render(<Control />);
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  expect([...present(0).slice(11, 13)]).toEqual([3, 2]);
  ui.render(null);
  await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
  ui.frame();
  expect([...present(0).slice(11, 13)]).toEqual([3, 2]);
  ui.destroy();
});

for (const hosted of [true, false]) {
  test(`live reduction settles instant values on the ${hosted ? 'host' : 'local'} clock`, async () => {
    const { ui, clock, present } = fixture(hosted);
    const ref = createRef<NodeHandle>();
    let x!: ReturnType<typeof useAnimatedValue>;
    function Control() {
      x = useAnimatedValue(0);
      return <View ref={ref} style={{ ...style, translateX: x }} />;
    }
    ui.render(<Control />);
    await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
    ui.frame();
    const pending = x.animateTo(80, { ...linear, reducedMotion: 'instant' });
    clock.set(25);
    ui.setReducedMotion(true);
    ui.frame();
    if (hosted) expect(present(25)[9]).toBe(160);
    expect(x.value).toBe(80);
    await expect(pending).resolves.toEqual({ value: 80, velocity: 0 });
    ui.destroy();
  });
}

test('a rejected replacement releases only the new graph and retries without doubling translation', async () => {
  const { ui, log, present, reject } = fixture();
  let x!: ReturnType<typeof useAnimatedValue>;
  function Control({ factor, ref }: { factor: number; ref: React.RefObject<NodeHandle | null> }) {
    x = useAnimatedValue(4);
    return <View ref={ref} style={{ ...style, translateX: x.linear(factor) }} />;
  }
  for (const factor of [2, 3]) {
    const ref = createRef<NodeHandle>();
    ui.render(<Control factor={factor} ref={ref} />);
    await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
    if (factor === 3) {
      reject(true);
      expect(() => ui.frame()).toThrow('Rejected bindings');
      const created = required(log.at(-2), 'at()');
      expect(created.op).toBe('derive');
      expect(log.at(-1)).toEqual({ op: 'destroy', handle: created.handle });
      x.snapTo(5);
      expect(present(0)[9]).toBe(20);
      reject(false);
    }
    ui.frame();
    expect(present(0)[9]).toBe(x.value * factor * 2);
  }
  ui.destroy();
});

test('late events after disposal cannot settle a sibling with matching handle and run IDs', async () => {
  const a = fixture(),
    b = fixture();
  const values: ReturnType<typeof useAnimatedValue>[] = [];
  function Control({ slot, ref }: { slot: number; ref: React.RefObject<NodeHandle | null> }) {
    const x = useAnimatedValue(0);
    values[slot] = x;
    return <View ref={ref} style={{ ...style, translateX: x }} />;
  }
  for (const [slot, f] of [a, b].entries()) {
    const ref = createRef<NodeHandle>();
    f.ui.render(<Control ref={ref} slot={slot} />);
    await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
    f.ui.frame();
  }
  const interrupted = nth(values, 0).animateTo(10, linear);
  const running = nth(values, 1).animateTo(20, linear);
  a.ui.destroy();
  required(
    a.ui.animatedValueEvent,
    'animatedValueEvent',
  )({ phase: 'completed', handle: nth(values, 0).handle, id: 1, value: 10, velocity: 0 });
  await expect(interrupted).rejects.toMatchObject({ value: 0 });
  expect(nth(values, 1).isRunning).toBe(true);
  b.present(100);
  await expect(running).resolves.toMatchObject({ value: 20 });
  b.ui.destroy();
});

test('unmount freezes a derived exit at the accepted presentation and survives rejection', async () => {
  const { ui, log, present, reject } = fixture();
  let x!: ReturnType<typeof useAnimatedValue>;
  const ref = createRef<NodeHandle>();
  function Panel() {
    x = useAnimatedValue(0);
    return <View ref={ref} exit={{ opacity: 0, animation: linear }} style={{ ...style, translateX: x.linear(2) }} />;
  }
  ui.render(<Panel />);
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  const running = x.animateTo(50, linear);
  expect(present(50)[9]).toBe(100);
  ui.render(null);
  await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
  await expect(running).rejects.toBeDefined();
  reject(true);
  expect(() => ui.frame()).toThrow('Rejected bindings');
  expect(log.some((c) => c.op === 'destroy')).toBe(false);
  expect(present(50)[9]).toBe(100);
  reject(false);
  ui.frame();
  const frame = present(50);
  expect(nth(frame, 2) + nth(frame, 9)).toBe(100);
  expect(log.filter((c) => c.op === 'destroy')).toHaveLength(2);
  ui.destroy();
});

test('an entrance owns only its active channels before handing back to the graph', async ({ onTestFinished }) => {
  const { ui, present, clock, frames } = fixture();
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  function Panel() {
    const value = useAnimatedValue(1);
    return (
      <View
        ref={ref}
        enter={{ opacity: 0, translateX: 0, scale: 0, animation: linear }}
        style={{ ...style, opacity: value, translateX: value, scale: value, translateY: value }}
      />
    );
  }
  ui.render(<Panel />);
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  expect([...present(0).slice(8, 13)]).toEqual([0, 0, 2, 0, 0]);
  expect(frames.at(-1)?.bindings).toHaveLength(1);
  clock.set(50);
  ui.frame();
  expect([...present(50).slice(8, 13)]).toEqual([0.5, 1, 2, 0.5, 0.5]);
  clock.set(100);
  ui.frame();
  expect(frames.at(-1)?.bindings).toHaveLength(5);
});

test('hover and press own the bound opacity until interaction ends', async ({ onTestFinished }) => {
  const { ui, host, present, clock } = fixture();
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  let scale!: ReturnType<typeof useAnimatedValue>;
  function Card() {
    scale = useAnimatedValue(1);
    const opacity = useAnimatedValue(1);
    return (
      <View
        ref={ref}
        style={{ ...style, opacity, scale }}
        onPress={() => {}}
        hoverStyle={{ opacity: 0.5, scaleX: 2 }}
        pressStyle={{ opacity: 0.25 }}
      />
    );
  }
  ui.render(<Card />);
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });

  ui.frame();
  const pointer = (type: 'pointermove' | 'pointerdown' | 'pointerup', x = 10) => {
    host.dispatch({
      type,
      x,
      y: 10,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: type === 'pointerdown' ? 1 : 0,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    });
    ui.frame();
    return present(clock.now())[8];
  };
  const scaling = scale.animateTo(3, linear);
  expect(present(50)[11]).toBe(2);
  pointer('pointermove');
  present(75);
  ui.frame();
  const hovered = present(75);
  expect(hovered[11]).toBeGreaterThanOrEqual(2.5);
  expect(hovered[12]).toBe(2.5);
  ui.setReducedMotion(true);
  expect(pointer('pointermove')).toBe(0.5);
  expect(pointer('pointerdown')).toBe(0.25);
  pointer('pointerup');
  expect(pointer('pointermove', 100)).toBe(1);
  ui.destroy();
  await expect(scaling).rejects.toBeInstanceOf(AnimationInterrupted);
});

test.each([true, false])('numeric takeover with axis retained: %s', async (retainAxis) => {
  const { ui, present } = fixture();
  try {
    const ref = createRef<NodeHandle>();
    let offset!: ReturnType<typeof useAnimatedValue>;
    let changed = false;
    function Card({ numeric = false }) {
      useLayoutEffect(() => {
        changed = numeric;
      }, [numeric]);
      offset = useAnimatedValue(0);
      const scale = useAnimatedValue(2);
      const axis = useAnimatedValue(3);
      return (
        <View
          layer
          ref={ref}
          transition={linear}
          style={{
            ...style,
            translateX: numeric ? 200 : offset,
            scale: numeric ? 1 : scale,
            scaleX: numeric && !retainAxis ? 1 : axis,
          }}
        />
      );
    }
    ui.render(<Card />);
    await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
    ui.frame();
    const moving = offset.animateTo(100, linear);
    expect(present(50)[9]).toBe(100);
    ui.render(<Card numeric />);
    await vi.waitFor(() => expect(changed).toBe(true), { interval: 2 });
    ui.frame();
    const start = present(50);
    expect(nth(start, 2) + nth(start, 9)).toBe(100);
    expect([...start.slice(11, 13)]).toEqual([3, 2]);
    present(100);
    ui.frame();
    const frame = present(100);
    expect(nth(frame, 2) + nth(frame, 9)).toBeCloseTo(250);
    if (retainAxis) expect(frame[11]).toBe(3);
    await expect(moving).resolves.toEqual({ value: 100, velocity: 0 });
  } finally {
    ui.destroy();
  }
});

test('negative bound scale collapses rather than reflecting the layer', async ({ onTestFinished }) => {
  const { ui, present } = fixture();
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  function Panel() {
    const scale = useAnimatedValue(-1);
    return <View ref={ref} style={{ ...style, scale, scaleY: scale }} />;
  }
  ui.render(<Panel />);
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  expect([...present(0).slice(11, 13)]).toEqual([0, 0]);
});

test.each([
  [0, false],
  [-1, false],
  [0, true],
] as const)('axis takeover with basis %s and recovery %s', async (initial, recover) => {
  let scale!: ReturnType<typeof useAnimatedValue>;
  const { ui, present, clock } = fixture();
  let changed = false;
  function Card({ numeric = false }) {
    useLayoutEffect(() => {
      changed = numeric;
    }, [numeric]);
    scale = useAnimatedValue(initial);
    const x = useAnimatedValue(3);
    return <View transition={linear} style={{ ...style, scale, scaleX: numeric ? 1 : x }} />;
  }
  try {
    ui.render(<Card />);
    await vi.waitFor(
      () => {
        ui.frame();
        expect([...present(0).slice(11, 13)]).toEqual([3, 0]);
      },
      { interval: 2 },
    );
    ui.render(<Card numeric />);
    await vi.waitFor(() => expect(changed).toBe(true), { interval: 2 });
    for (const time of [0, 50, 100, 150]) {
      clock.set(time);
      if (recover && time === 50) scale.snapTo(2);
      ui.frame();
      const axes = [...present(time).slice(11, 13)];
      if (recover && time >= 50) expect(axes).toEqual([1.5 + (0.5 * (time - 50)) / 100, 2]);
      else expect(axes).toEqual([Math.max(0, 3 * (1 - time / 100)), 0]);
    }
  } finally {
    ui.destroy();
  }
});

test('an entrance approaches a moving hosted target and uses root timing defaults', async ({ onTestFinished }) => {
  const { ui, present, clock } = fixture();
  onTestFinished(ui.destroy);
  ui.setMotion({ ...defaultPlatformMotion, duration: 1000 });
  const ref = createRef<NodeHandle>();
  let alpha!: ReturnType<typeof useAnimatedValue>;
  let x!: ReturnType<typeof useAnimatedValue>;
  function Panel() {
    alpha = useAnimatedValue(1);
    x = useAnimatedValue(0);
    return (
      <View ref={ref} enter={{ opacity: 0, animation: linear }} style={{ ...style, opacity: alpha, translateX: x }} />
    );
  }
  ui.render(<Panel />);
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  const fading = alpha.animateTo(0.5, linear);
  const moving = x.animateTo(100, { ...linear, duration: 'platform' });
  present(99);
  ui.frame();
  expect.soft(present(99)[8]).toBeCloseTo(0.505 * 0.99);
  clock.set(100);
  ui.frame();
  expect(present(100)[8]).toBeCloseTo(0.5);
  expect(present(250)[9]).toBeCloseTo(50);
  await expect(fading).resolves.toEqual({ value: 0.5, velocity: 0 });
  ui.destroy();
  await expect(moving).rejects.toBeInstanceOf(AnimationInterrupted);
});

test.each(['scale', 'scaleX'] as const)(
  'an independent axis reaches its own target during a %s entrance',
  async (channel) => {
    const { ui, present, clock } = fixture();
    const ref = createRef<NodeHandle>();
    function Panel() {
      const scale = useAnimatedValue(2);
      const scaleX = useAnimatedValue(3);
      return <View ref={ref} enter={{ [channel]: 0, animation: linear }} style={{ ...style, scale, scaleX }} />;
    }
    ui.render(<Panel />);
    await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
    ui.frame();
    present(0);
    for (const time of [99, 100]) {
      clock.set(time);
      ui.frame();
      const frame = present(time);
      expect(frame[11]).toBeCloseTo((3 * time) / 100);
      expect(frame[12]).toBeCloseTo(channel === 'scale' ? (2 * time) / 100 : 2);
    }
    ui.destroy();
  },
);

test('a new expression samples its running input before the first entrance frame', async ({ onTestFinished }) => {
  const { ui, present } = fixture();
  onTestFinished(ui.destroy);
  let source!: ReturnType<typeof useAnimatedValue>;
  let show!: () => void;
  const ref = createRef<NodeHandle>();
  function App() {
    source = useAnimatedValue(0);
    const [visible, set] = useState(false);
    show = () => set(true);
    return visible ? (
      <View
        key="new"
        ref={ref}
        style={{ ...style, translateX: source.linear(2) }}
        enter={{ translateX: 0, animation: linear }}
      />
    ) : (
      <View key="old" style={{ ...style, translateX: source }} />
    );
  }
  ui.render(<App />);
  await vi.waitFor(() => expect(show).toBeDefined(), { interval: 2 });
  ui.frame();
  const moving = source.animateTo(100, linear);
  present(50);
  show();
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  expect(present(50)[9]).toBeCloseTo(0);
  present(51);
  ui.frame();
  expect(present(51)[9]).toBeCloseTo(2.04);
  ui.destroy();
  await expect(moving).rejects.toBeInstanceOf(AnimationInterrupted);
});
test('an interrupted axis entrance retires in layer units', async () => {
  // Exercise the internal presence channel set without widening public Enter.
  const entrance = { scaleX: 0, animation: linear };
  const { ui, present, clock } = fixture();
  const ref = createRef<NodeHandle>();
  function Control() {
    const scale = useAnimatedValue(2);
    const horizontal = useAnimatedValue(3);
    return (
      <View
        ref={ref}
        enter={entrance}
        exit={{ opacity: 0, animation: linear }}
        style={{ ...style, scale, scaleX: horizontal }}
      />
    );
  }
  ui.render(<Control />);
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  clock.set(50);
  ui.frame();
  expect([...present(50).slice(11, 13)]).toEqual([1.5, 2]);
  ui.render(null);
  await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
  ui.frame();
  expect([...present(50).slice(11, 13)]).toEqual([1.5, 2]);
  ui.destroy();
});

test.each([true, false])('uniform numeric handoff keeps the accepted axes, autoreverse: %s', async (reverse) => {
  const { ui, present, clock } = fixture();
  onTestFinished(ui.destroy);
  let changed = false;
  function Card({ numeric = false }) {
    useLayoutEffect(() => {
      changed = numeric;
    }, [numeric]);
    const uniform = useAnimatedValue(reverse ? 2 : -1);
    const axis = useAnimatedValue(3);
    return (
      <View
        layer
        transition={reverse ? { ...linear, autoreverse: true, repeat: 1 } : linear}
        style={{ ...style, scale: numeric ? (reverse ? 4 : 1) : uniform, ...(reverse ? { scaleX: axis } : {}) }}
      />
    );
  }
  const origin = reverse ? [3, 2] : [0, 0];
  ui.render(<Card />);
  await vi.waitFor(
    () => {
      ui.frame();
      expect([...present(0).slice(11, 13)]).toEqual(origin);
    },
    { interval: 2 },
  );
  ui.render(<Card numeric />);
  await vi.waitFor(() => expect(changed).toBe(true), { interval: 2 });
  for (const time of [0, 50, 100, 150, 200, 250]) {
    if (time === 250) ui.setReducedMotion(true);
    clock.set(time);
    ui.frame();
    const p = reverse ? Math.max(0, 1 - Math.abs(1 - time / 100)) : Math.min(1, time / 100);
    // A zero-scale local layer is culled; it must grow from zero, not one.
    if (!reverse && time === 0) {
      expect(present(time)).toHaveLength(0);
      continue;
    }
    expect([...present(time).slice(11, 13)]).toEqual(reverse ? [3 * (1 + 3 * p), 2 + 2 * p] : [p, p]);
  }
});

test.each(['scaleX', 'scaleY'] as const)(
  'preserves independent %s when both collapsed bindings become numeric',
  async (key) => {
    const { ui, present, clock } = fixture();
    onTestFinished(ui.destroy);
    let changed = false;
    function Card({ numeric = false }) {
      useLayoutEffect(() => {
        changed = numeric;
      }, [numeric]);
      const uniform = useAnimatedValue(-1);
      const axis = useAnimatedValue(3);
      return (
        <View
          layer
          transition={{ scale: linear, [key]: linear, [key === 'scaleX' ? 'scaleY' : 'scaleX']: 0 }}
          style={{ ...style, scale: numeric ? 1 : uniform, [key]: numeric ? 1 : axis }}
        />
      );
    }
    const axes = (p: number) => (key === 'scaleX' ? [3 - 2 * p, p] : [p, 3 - 2 * p]);
    ui.render(<Card />);
    await vi.waitFor(
      () => {
        ui.frame();
        expect([...present(0).slice(11, 13)]).toEqual(axes(0));
      },
      { interval: 2 },
    );
    ui.render(<Card numeric />);
    await vi.waitFor(() => expect(changed).toBe(true), { interval: 2 });
    for (const time of [0, 50, 100, 150]) {
      clock.set(time);
      ui.frame();
      if (time === 0) expect(present(time)).toHaveLength(0);
      else expect([...present(time).slice(11, 13)]).toEqual(axes(Math.min(1, time / 100)));
    }
  },
);

test.each([false, true])(
  'a numeric uniform handoff composes with the running entrance, retarget: %s',
  async (retarget) => {
    const { ui, present, clock } = fixture();
    onTestFinished(ui.destroy);
    const enter = { scale: 0, animation: linear };
    let mounted = false,
      changed = 0;
    function Card({ numeric = 0 }) {
      useLayoutEffect(() => {
        mounted = true;
        changed = numeric;
      }, [numeric]);
      const uniform = useAnimatedValue(2);
      const axis = useAnimatedValue(3);
      return (
        <View layer enter={enter} transition={linear} style={{ ...style, scale: numeric || uniform, scaleX: axis }} />
      );
    }
    ui.render(<Card />);
    await vi.waitFor(() => expect(mounted).toBe(true), { interval: 2 });
    ui.frame();
    present(0);
    clock.set(50);
    ui.frame();
    expect([...present(50).slice(11, 13)]).toEqual([1.5, 1]);
    ui.render(<Card numeric={4} />);
    await vi.waitFor(() => expect(changed).toBe(4), { interval: 2 });
    for (const t of [50, 75, 99, 100, 101, 150]) {
      clock.set(t);
      ui.frame();
      if (retarget && t === 75) {
        expect(present(75)[11]).toBeCloseTo(3.9375);
        ui.render(<Card numeric={6} />);
        await vi.waitFor(() => expect(changed).toBe(6), { interval: 2 });
        ui.frame();
      }
      const frame = present(t);
      if (retarget && t >= 75) {
        const p = (t - 75) / 100;
        expect(frame[11]).toBeCloseTo(3 * (1.75 + 4.25 * p) * Math.min(1, t / 100));
        expect(frame[12]).toBeCloseTo((2.5 + 3.5 * p) * Math.min(1, t / 100));
        continue;
      }
      const p = (t - 50) / 100;
      expect(frame[11]).toBeCloseTo(3 * (1 + 3 * p) * Math.min(1, t / 100));
      expect(frame[12]).toBeCloseTo((2 + 2 * p) * Math.min(1, t / 100));
    }
  },
);

test('ownership alone animates an independent multiplier when the scalar is unchanged', async () => {
  const { ui, present, clock } = fixture();
  onTestFinished(ui.destroy);
  let value = false;
  function Card({ numeric = false }) {
    useLayoutEffect(() => {
      value = numeric;
    }, [numeric]);
    const uniform = useAnimatedValue(2);
    const axis = useAnimatedValue(3);
    return <View layer transition={linear} style={{ ...style, scale: numeric ? 2 : uniform, scaleX: axis }} />;
  }
  ui.render(<Card />);
  await vi.waitFor(
    () => {
      ui.frame();
      expect([...present(0).slice(11, 13)]).toEqual([3, 2]);
    },
    { interval: 2 },
  );
  ui.render(<Card numeric />);
  await vi.waitFor(() => expect(value).toBe(true), { interval: 2 });
  for (const t of [0, 50, 100, 150]) {
    clock.set(t);
    ui.frame();
    expect([...present(t).slice(11, 13)]).toEqual([3 + 3 * Math.min(1, t / 100), 2]);
  }
});
