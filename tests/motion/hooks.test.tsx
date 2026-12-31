import { readFile } from 'node:fs/promises';
import { Activity, createRef, useLayoutEffect } from 'react';
import { expect, test, vi } from 'vitest';
import {
  View,
  Line,
  createPortableUI,
  RecordingRenderer,
  FontBook,
  createHeadlessHost,
  DRAW_COMMAND_STRIDE,
  type NodeHandle,
  type PlatformMotion,
  type TimelineHandle,
  useTimeline,
  useAnimatedValue,
  createTimeline,
  animate,
  step,
  label,
  sequence,
  parallel,
  stagger,
} from '../../src/core.ts';
import { YogaLayout } from '../../src/wasm/layout.ts';
import { createMotionHarness } from '../support/motion-harness.ts';
import { present } from '../../src/present.ts';
import { nth } from '../support/narrow.ts';

const linear = { type: 'timing', duration: 100, curve: 'linear' } as const;
async function fixture(reducedMotion = false, motion?: PlatformMotion) {
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../../assets/layout.wasm', import.meta.url))),
  );
  const renderer = new RecordingRenderer();
  const ui = createPortableUI({
    host: createHeadlessHost({ width: 400, height: 300 }),
    layout,
    renderer,
    fonts: new FontBook(),
    reducedMotion,
    motion,
    profile: true,
  });
  return {
    ui,
    frame(time: number) {
      ui.frame(time);
      return renderer.frame.commands;
    },
  };
}
const mounted = (...refs: { readonly current: NodeHandle | null }[]) =>
  vi.waitFor(() => refs.forEach((ref) => expect(ref.current).not.toBeNull()), { interval: 5 });
const style = { width: 100, height: 50, background: '#ff0000' };

test('a state-driven entrance reverses into its exit with staggered steps and a single clock', async () => {
  const { ui, frame } = await fixture();
  const panel = createRef<NodeHandle>(),
    row = createRef<NodeHandle>();
  const done: number[] = [];
  let handle!: TimelineHandle;
  function Panel({ open }: { open: boolean }) {
    handle = useTimeline(
      () =>
        sequence([
          parallel([
            animate(panel, { translateY: { from: 20 } }, linear),
            animate(panel, { opacity: { from: 0 } }, linear),
          ]),
          label('rows'),
          stagger(40, [
            animate(panel, { background: '#00ff00' }, linear),
            animate(row, { translateX: [10, 0] }, linear),
          ]),
        ]),
      [],
      { active: open, onFinished: (direction) => done.push(direction) },
    );
    return (
      <View ref={panel} style={style}>
        <View ref={row} style={style} />
      </View>
    );
  }
  ui.render(<Panel open />);
  await mounted(panel, row);
  expect(frame(1000)).toHaveLength(0);
  const mid = frame(1050);
  expect(mid[2]).toBe(10);
  expect(mid[8]).toBe(0.5);
  expect(mid[DRAW_COMMAND_STRIDE + 8]).toBe(0.5);
  const entering = frame(1190);
  expect(entering[DRAW_COMMAND_STRIDE + 1]).toBe(5);
  expect(entering[6]).toBeCloseTo(0.9);
  frame(1240);
  expect(await handle.finished).toBe(true);
  expect(done).toEqual([1]);
  ui.render(<Panel open={false} />);
  await vi.waitFor(() => expect(handle.direction).toBe(-1), { interval: 5 });
  frame(1400);
  expect(handle.direction).toBe(-1);
  expect(frame(1450)[DRAW_COMMAND_STRIDE + 1]).toBe(5);
  expect(frame(1640)).toHaveLength(0);
  expect(await handle.finished).toBe(true);
  expect(done).toEqual([1, -1]);
  ui.destroy();
});
test('timeline steps sample animated style values and return to their bindings on cancellation', async () => {
  const { ui, frame } = await fixture();
  const target = createRef<NodeHandle>();
  function Bound() {
    const offset = useAnimatedValue(10);
    const opacity = useAnimatedValue(0.5);
    return <View ref={target} style={{ ...style, translateX: offset, opacity }} />;
  }
  ui.render(<Bound />);
  await mounted(target);
  const handle = createTimeline(animate(target, { translateX: 50, opacity: 1 }, linear));
  handle.seek(50);
  const mid = frame(0);
  expect(mid[1]).toBe(30);
  expect(mid[8]).toBe(0.75);
  handle.cancel();
  const rest = frame(10);
  expect(rest[1]).toBe(10);
  expect(rest[8]).toBe(0.5);
  ui.destroy();
});

test('label seeks, speed changes, pauses, cancellation and scale preserve the model', async () => {
  const { ui, frame } = await fixture();
  const target = createRef<NodeHandle>();
  ui.render(<View ref={target} style={style} />);
  await mounted(target);
  const handle = createTimeline(
    sequence([
      animate(target, { translateX: 20 }, linear),
      step({ target, values: { translateX: 60, scale: 0.5 } }, linear, { label: 'shrink' }),
    ]),
  );
  handle.seek('shrink');
  expect(frame(40)[1]).toBe(20);
  expect(frame(400)[1]).toBe(20);
  handle.speed(2);
  handle.play();
  frame(500);
  const mid = frame(525);
  expect(mid[3]).toBe(75);
  expect(mid[1]).toBe(52.5);
  handle.pause();
  frame(525);
  expect(frame(900)[3]).toBe(75);
  handle.cancel();
  expect(await handle.finished).toBe(false);
  expect(frame(950)[1]).toBe(0);
  expect(frame(950)[3]).toBe(100);
  ui.destroy();
});
test('reduced motion jumps movement while fading, unless explicitly kept', async () => {
  const { ui, frame } = await fixture(true);
  const target = createRef<NodeHandle>();
  ui.render(<View ref={target} style={style} />);
  await mounted(target);
  const handle = createTimeline(
    parallel([
      animate(target, { translateX: 40, opacity: 0.5 }, linear),
      animate(target, { translateY: 40 }, { ...linear, reducedMotion: 'keep' }),
    ]),
  );
  handle.play();
  frame(0);
  const mid = frame(50);
  expect(mid[1]).toBe(40);
  expect(mid[2]).toBe(20);
  expect(mid[8]).toBeCloseTo(0.75);
  ui.destroy();
  expect(await handle.finished).toBe(false);
});
test('reject mixed roots, stale handles, invalid labels and cancel on target removal', async () => {
  const a = await fixture(),
    b = await fixture();
  const one = createRef<NodeHandle>(),
    two = createRef<NodeHandle>();
  a.ui.render(<View ref={one} style={style} />);
  b.ui.render(<View ref={two} style={style} />);
  await mounted(one, two);
  const node = present(one.current, 'mounted node');
  const item = animate(node, { opacity: 0.5 }, linear);
  expect(() => createTimeline(parallel([item, animate(two, { opacity: 0 }, linear)]))).toThrow(/root/);
  expect(() => createTimeline(animate(node, { opacity: 0 }, linear, { at: { label: 'missing' } }))).toThrow(/label/);
  const handle = createTimeline(item);
  expect(() => handle.seek('missing')).toThrow(/label/);
  expect(() => handle.speed(0)).toThrow(/positive/);
  expect(() => handle.seek(NaN)).toThrow(/finite/);
  handle.play();
  a.frame(0);
  a.ui.render(null);

  expect(await handle.finished).toBe(false);
  expect(() => createTimeline(item)).toThrow(/mounted/);
  a.ui.destroy();
  b.ui.destroy();
});

test('implicit starts honor autoreversed endpoints and reject mismatched keyframes before registration', async () => {
  const { ui, frame } = await fixture();
  const target = createRef<NodeHandle>();
  ui.render(<View ref={target} style={style} />);
  await mounted(target);
  expect(() =>
    createTimeline(
      animate(
        target,
        { background: '#00ff00' },
        { type: 'keyframes', duration: 100, frames: [{ offset: 0.5, value: 5 }] },
      ),
    ),
  ).toThrow(/keyframe/);
  const h = createTimeline(
    sequence([
      animate(target, { translateX: 20 }, { ...linear, autoreverse: true, repeat: 1 }),
      animate(target, { translateX: 100 }, linear),
    ]),
  );
  h.seek(250);
  expect(frame(0)[1]).toBe(50);
  ui.destroy();
});

test('a replacement before the completion microtask cannot deliver a stale callback', async () => {
  const { ui, frame } = await fixture();
  const target = createRef<NodeHandle>();
  const done: number[] = [];
  let handle!: TimelineHandle;
  function Reveal({ value, active }: { value: number; active: boolean }) {
    handle = useTimeline(() => animate(target, { translateX: value }, linear), [value], {
      active,
      onFinished: (direction) => done.push(direction),
    });
    return <View ref={target} style={style} />;
  }
  ui.render(<Reveal active value={80} />);
  await mounted(target);
  frame(0);
  frame(100);
  handle.reverse();
  frame(100);
  await Promise.resolve();
  expect(done).toEqual([]);
  const old = handle.finished;
  ui.render(<Reveal active={false} value={60} />);
  expect(await old).toBe(false);
  expect(frame(200)[1]).toBe(0);
  expect(frame(500)[1]).toBe(0);
  handle.play();
  frame(600);
  expect(frame(650)[1]).toBe(30);
  ui.destroy();
  expect(await handle.finished).toBe(false);
});

test('a new timeline starts at the last presented position instead of jumping back to the style', async () => {
  const { ui, frame } = await fixture();
  const target = createRef<NodeHandle>();
  ui.render(<View ref={target} style={style} />);
  await mounted(target);
  const first = createTimeline(
    animate(target, { translateX: 100, opacity: 0.5, background: '#00ff00', scale: 0.5 }, linear),
  );
  first.seek(50);
  const midway = frame(0);
  const second = createTimeline(
    animate(target, { translateX: 150, opacity: 1, background: '#0000ff', scale: 1 }, linear),
  );
  second.play();
  expect(frame(10)).toEqual(midway);
  expect(frame(60)[1]).toBe(106.25);
  second.cancel();
  expect(frame(70)).toEqual(midway);
  ui.destroy();
});
test('timeline transforms move a relative line and scale its endpoints about their midpoint', async () => {
  const { ui, frame } = await fixture();
  const target = createRef<NodeHandle>();
  ui.render(
    <View style={{ width: 100, height: 50 }}>
      <Line ref={target} relative from={[0, 0]} to={[1, 1]} width={4} />
    </View>,
  );
  await mounted(target);
  const handle = createTimeline(animate(target, { translateX: 20, translateY: 10, scale: 0.5 }, linear));
  expect([...frame(0).slice(1, 5)]).toEqual([0, 0, 100, 50]);
  handle.seek(100);
  const drawing = frame(50);
  expect([...drawing.slice(1, 5)]).toEqual([45, 22.5, 95, 47.5]);
  expect(drawing[9]).toBe(2);
  ui.destroy();
});

test('overlapping channels continue at their interruption time but explicit starts still win', async () => {
  const { ui, frame } = await fixture();
  const target = createRef<NodeHandle>();
  ui.render(<View ref={target} style={style} />);
  await mounted(target);
  const motion = createTimeline(
    sequence([
      animate(target, { translateX: 100, translateY: 100, opacity: 0.5, background: '#00ff00' }, linear),
      animate(target, { translateX: 200, translateY: [80, 100], opacity: 1, background: '#0000ff' }, linear, {
        at: -50,
      }),
    ]),
  );
  motion.seek(49);
  expect(frame(0)[1]).toBe(49);
  motion.seek(50);
  const overlap = frame(1);
  expect(overlap[1]).toBe(50);
  expect(overlap[2]).toBe(80);
  expect(overlap[8]).toBe(0.75);
  expect(overlap[5]).toBe(0.375);
  expect(overlap[6]).toBe(0.375);
  motion.seek(100);
  expect(frame(2)[1]).toBe(125);
  ui.destroy();
});

test('implicit starts follow clock order rather than declaration order', async () => {
  const { ui, frame } = await fixture();
  const target = createRef<NodeHandle>();
  ui.render(<View ref={target} style={style} />);
  await mounted(target);
  const h = createTimeline(
    parallel([animate(target, { translateX: 200 }, linear, { at: 50 }), animate(target, { translateX: 100 }, linear)]),
  );
  h.seek(25);
  expect(frame(0)[1]).toBe(25);
  h.seek(100);
  expect(frame(1)[1]).toBe(125);
  ui.destroy();
});

test('a spring starting at the interrupted value updates the following placement', async () => {
  const { ui, frame } = await fixture();
  const target = createRef<NodeHandle>();
  ui.render(<View ref={target} style={style} />);
  await mounted(target);
  const h = createTimeline(
    sequence([
      animate(target, { translateX: 100 }, linear),
      animate(target, { translateX: 50 }, { type: 'spring' }, { at: -50 }),
      animate(target, { translateX: 150 }, linear),
    ]),
  );
  h.seek(100);
  expect(frame(0)[1]).toBe(100);
  ui.destroy();
});

test('child layout effects control the replacement handle before the parent attaches it', async () => {
  const { ui, frame } = await fixture();
  const target = createRef<NodeHandle>();
  const handles: TimelineHandle[] = [];
  function Control({ handle, value }: { handle: TimelineHandle; value: number }) {
    useLayoutEffect(() => {
      handles.push(handle);
      handle.seek(50);
      handle.play();
      if (value === 300) handle.cancel();
    }, [handle, value]);
    return null;
  }
  function Panel({ value }: { value: number }) {
    const handle = useTimeline(() => animate(target, { translateX: [0, value] }, linear), [value]);
    return (
      <View ref={target} style={style}>
        <Control handle={handle} value={value} />
      </View>
    );
  }
  ui.render(<Panel value={100} />);
  await mounted(target);
  expect(frame(0)[1]).toBe(50);
  ui.render(<Panel value={200} />);
  await vi.waitFor(() => expect(handles).toHaveLength(2), { interval: 5 });
  expect(frame(100)[1]).toBe(100);
  nth(handles, 0).cancel();
  expect(frame(125)[1]).toBe(150);
  ui.render(<Panel value={300} />);
  await vi.waitFor(() => expect(handles).toHaveLength(3), { interval: 5 });
  expect(frame(200)[1]).toBe(0);
  expect(await nth(handles, 2).finished).toBe(false);
  ui.destroy();
});

test.each(['visible', 'hidden'])(
  'layout effect replay accepts commands until explicit cancellation while %s',
  async (when) => {
    const { ui, frame } = await fixture();
    const target = createRef<NodeHandle>();
    let current!: TimelineHandle;
    let setups = 0,
      cleanups = 0;
    function Control({ handle }: { handle: TimelineHandle }) {
      useLayoutEffect(() => {
        current = handle;
        setups++;
        handle.seek(50);
        handle.play();
        return () => {
          cleanups++;
        };
      }, [handle]);
      return null;
    }
    function Panel() {
      const handle = useTimeline(() => animate(target, { translateX: [0, 100] }, linear), []);
      return (
        <View ref={target} style={style}>
          <Control handle={handle} />
        </View>
      );
    }
    ui.render(
      <Activity mode="visible">
        <Panel />
      </Activity>,
    );
    await mounted(target);
    expect(frame(0)[1]).toBe(50);
    ui.render(
      <Activity mode="hidden">
        <Panel />
      </Activity>,
    );
    await vi.waitFor(() => expect(cleanups).toBe(1), { interval: 5 });
    ui.render(
      <Activity mode="visible">
        <Panel />
      </Activity>,
    );
    await vi.waitFor(() => expect(setups).toBe(2), { interval: 5 });
    expect(frame(0)[1]).toBe(50);
    expect(frame(25)[1]).toBe(75);
    if (when === 'visible') current.cancel();
    ui.render(
      <Activity mode="hidden">
        <Panel />
      </Activity>,
    );
    await vi.waitFor(() => expect(cleanups).toBe(2), { interval: 5 });
    if (when === 'hidden') {
      current.seek(30);
      current.play();
      const pending = current.finished;
      current.cancel();
      expect(await Promise.race([pending, Promise.resolve('unsettled')])).toBe(false);
    }
    ui.render(
      <Activity mode="visible">
        <Panel />
      </Activity>,
    );
    await vi.waitFor(() => expect(setups).toBe(3), { interval: 5 });
    expect(frame(50)[1]).toBe(0);
    expect(await current.finished).toBe(false);
    ui.destroy();
  },
);

test('a cached target wakes on seek and cancellation without relayout or walking a static sibling', async () => {
  const { ui, frame } = await fixture();
  const target = createRef<NodeHandle>();
  ui.render(
    <View>
      <View ref={target} style={style} />
      <View style={style} />
    </View>,
  );
  await mounted(target);
  frame(0);
  expect(ui.frame(1).profile).toMatchObject({ walkedNodes: 1, layoutPasses: 0, paintedNodes: 4 });
  const handle = createTimeline(animate(target, { translateX: 100 }, linear));
  handle.seek(50);
  expect(ui.frame(2).profile).toMatchObject({ walkedNodes: 3, layoutPasses: 0 });
  expect(frame(3)[1]).toBe(50);
  expect(ui.frame(4).profile?.walkedNodes).toBe(1);
  handle.cancel();
  expect(frame(5)[1]).toBe(0);
  expect(ui.frame(6).profile?.walkedNodes).toBe(1);
  ui.destroy();
});

test('retaining roots wake on timeline commands and sample until paused or cancelled', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const panel = createRef<NodeHandle>();
  const idle = await ui.render(<View ref={panel} style={style} />);
  expect(ui.advance(1)).toBe(idle);
  const handle = createTimeline(animate(panel, { translateX: [0, 80] }, linear));
  handle.play();
  const start = ui.advance(1);
  expect(start).not.toBe(idle);
  expect(ui.advance(50).commands[1]).toBe(40);
  handle.pause();
  const paused = ui.advance(0);
  expect(ui.advance(50)).toBe(paused);
  handle.seek(75);
  expect(ui.advance(1).commands[1]).toBe(60);
  handle.cancel();
  expect(ui.advance(1).commands[1]).toBe(0);
});

test('timeline placements and implicit starts use a snapshot of the root motion defaults', async ({
  onTestFinished,
}) => {
  const motion = { duration: 80, curve: [0, 0, 1, 1] as const, animationScale: 2, reducedMotion: false };
  const { ui, frame } = await fixture(false, motion);
  onTestFinished(() => ui.destroy());
  const panel = createRef<NodeHandle>();
  ui.render(<View ref={panel} style={style} />);
  await mounted(panel);
  const handle = createTimeline(
    sequence([
      animate(panel, { translateX: 100 }, undefined, { at: 10 }),
      animate(panel, { translateX: 0 }, linear, { at: -40 }),
    ]),
  );
  motion.animationScale = 0;
  motion.duration = 10;
  handle.play();
  frame(0);
  expect(frame(60)[1]).toBeCloseTo(25);
  expect(frame(100)[1]).toBeCloseTo(50);
  expect(frame(200)[1]).toBeCloseTo(25);
  expect(frame(300)[1]).toBe(0);
});

test('zero animation scale skips stagger intervals, placement offsets, fades and kept movement', async ({
  onTestFinished,
}) => {
  const { ui, frame } = await fixture(false, {
    duration: 80,
    curve: [0, 0, 1, 1],
    animationScale: 0,
    reducedMotion: false,
  });
  onTestFinished(() => ui.destroy());
  const panel = createRef<NodeHandle>();
  ui.render(<View ref={panel} style={style} />);
  await mounted(panel);
  const handle = createTimeline(
    stagger(50, [
      animate(panel, { opacity: 0.5 }),
      animate(panel, { translateX: 60 }, { ...linear, delay: 20, reducedMotion: 'keep' }, { at: 40 }),
    ]),
  );
  handle.play();
  const initial = frame(0);
  expect(initial[1]).toBe(60);
  expect(initial[8]).toBeCloseTo(0.5);
});
