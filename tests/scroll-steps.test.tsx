import { readFile } from 'node:fs/promises';
import { createRef, useEffect } from 'react';
import type { HostNode } from '../src/runtime/nodes.ts';
import { expect, it, onTestFinished } from 'vitest';
import {
  createHeadlessHost,
  createPortableUI,
  createScrollHandle,
  defaultPlatformMotion,
  FontBook,
  RecordingRenderer,
  ScrollArea,
  View,
  type ViewProps,
} from '../src/core.ts';
import { YogaLayout } from '../src/wasm/layout.ts';

async function fixture(props: ViewProps = {}) {
  let now = 0;
  const host = createHeadlessHost({ width: 300, height: 300 }, { clock: { now: () => now } });
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const ui = createPortableUI({
    host,
    layout,
    renderer: new RecordingRenderer(),
    fonts: new FontBook(),
    retainFrame: true,
  });
  onTestFinished(() => ui.destroy());
  const scroll = createScrollHandle();
  function Region({ ready, height, options }: { ready: () => void; height: number; options: ViewProps }) {
    useEffect(() => ready(), [ready]);
    return (
      <ScrollArea
        id="list"
        label="List"
        keyboardScroll
        smoothScrollSteps
        scrollHandle={scroll}
        {...options}
        style={{ width: 200, height: 100, background: '#123456' }}
      >
        <View style={{ height, flexShrink: 0 }}>
          <View label="Item" id="item" focusable style={{ position: 'absolute', top: 60, width: 100, height: 30 }} />
        </View>
      </ScrollArea>
    );
  }
  const render = (options = props, height = 600) =>
    new Promise<void>((resolve) => ui.render(<Region ready={resolve} height={height} options={options} />));
  const frame = (at: number) => {
    now = at;
    ui.frame();
    return scroll.getSnapshot().offset;
  };
  await render();
  frame(0);
  expect(ui.focus('list')).toBe(true);
  const key = (key: string, repeat = false) => host.dispatch({ type: 'keydown', key, repeat });
  const wheel = (deltaY: number, deltaMode: number, other = {}) =>
    host.dispatch({ type: 'wheel', x: 50, y: 50, deltaY, deltaMode, ...other });
  return {
    ui,
    host,
    scroll,
    render,
    frame,
    key,
    wheel,
    at: (time: number) => {
      now = time;
    },
  };
}

it('accumulates repeated keys and line/page units against one destination', async () => {
  const { frame, key, wheel, ui } = await fixture();
  expect(key('ArrowDown')).toBe(true);
  expect(key('ArrowDown', true)).toBe(true);
  expect(wheel(1, 1)).toBe(true);
  expect(wheel(1, 2)).toBe(true);
  expect(frame(0)).toBe(0);
  expect(frame(55)).toBeCloseTo(228 * (1 - Math.exp(-1)), 6);
  expect(frame(55)).toBeCloseTo(228 * (1 - Math.exp(-1)), 6);
  expect(frame(500)).toBe(228);
  frame(2500);
  expect(ui.frame(2600).drawCalls).toBe(0);
});

it('keeps the same trajectory when retargeted between frames', async () => {
  const a = await fixture(),
    b = await fixture();
  a.key('End');
  b.key('End');
  a.frame(16);
  a.frame(32);
  a.frame(50);
  b.at(50);
  a.wheel(-3, 1);
  b.wheel(-3, 1);
  expect(a.frame(120)).toBeCloseTo(b.frame(120), 6);
  expect(b.frame(500)).toBe(404);
  b.key('Home');
  expect(b.frame(555)).toBeCloseTo(404 / Math.E, 6);
});

it('does not smooth or echo pixel or platform momentum deltas', async () => {
  const { frame, key, wheel } = await fixture();
  key('End');
  const position = frame(20);
  expect(wheel(11, 0)).toBe(true);
  expect(frame(40)).toBeCloseTo(position + 11);
  expect(frame(500)).toBeCloseTo(position + 11);
  key('Home');
  expect(wheel(-1, 1, { momentumPhase: 'changed' })).toBe(true);
  expect(frame(1000)).toBeCloseTo(position + 11 - 32);
  expect(wheel(1, 1, { phase: 'changed' })).toBe(true);
  expect(frame(1000)).toBeCloseTo(position + 11);
});

it('honors live reduced motion, shortcuts and application handlers', async () => {
  const { frame, key, wheel, ui } = await fixture({
    onWheel: (e) => {
      if (e.deltaY === 3) e.preventDefault();
    },
  });
  key('PageDown');
  expect(frame(10)).toBeLessThan(85);
  ui.setMotion({ ...defaultPlatformMotion, reducedMotion: true });
  expect(frame(20)).toBe(85);
  wheel(3, 1);
  expect(wheel(2, 1, { ctrlKey: true })).toBe(false);
  expect(frame(30)).toBe(85);
  wheel(1, 2);
  expect(frame(30)).toBe(185);
  key('End');
  expect(frame(30)).toBe(500);
  expect(wheel(1, 1)).toBe(false);
});

it.each(['command', 'touch', 'opt-out', 'handle'])('stops at the observed offset on %s', async (kind) => {
  const { frame, key, host, scroll, render } = await fixture();
  key('End');
  const position = frame(55);
  expect(position).toBeLessThan(500);
  const replacement = createScrollHandle();
  if (kind === 'command') scroll.scrollTo(position);
  if (kind === 'touch') host.dispatch({ type: 'pointerdown', pointerType: 'touch', x: 50, y: 50 });
  if (kind === 'opt-out') await render({ smoothScrollSteps: false });
  if (kind === 'handle') await render({ scrollHandle: replacement });
  frame(1000);
  expect((kind === 'handle' ? replacement : scroll).getSnapshot().offset).toBeCloseTo(position);
});

it('clamps a destination to the new content bounds without restoring a stale target', async () => {
  const { frame, key, render } = await fixture();
  key('End');
  frame(10);
  await render({}, 300);
  expect(frame(20)).toBeLessThan(200);
  await render({}, 800);
  expect(frame(500)).toBe(200);
});

it('keeps a moving boundary step without claiming zero vertical travel', async () => {
  const { frame, key, wheel } = await fixture();
  key('End');
  frame(20);
  expect(wheel(1, 1)).toBe(true);
  expect(wheel(0, 1, { deltaX: 1 })).toBe(false);
  expect(frame(500)).toBe(500);
  expect(wheel(1, 1)).toBe(false);
});

it('drops a pending step when its region is destroyed', async () => {
  const { ui, scroll, key, frame } = await fixture();
  key('End');
  frame(55);
  await new Promise<void>((resolve) => {
    function Empty() {
      useEffect(() => resolve(), []);
      return null;
    }
    ui.render(<Empty />);
  });
  frame(100);
  expect(scroll.getSnapshot().connected).toBe(false);
  frame(700);
  expect(scroll.getSnapshot().connected).toBe(false);
});

it('keyboard seek supersedes ongoing glide', async () => {
  const { host, key, frame, at, ui } = await fixture({ touchMomentum: true });
  function touch(type: string, time: number, y: number) {
    at(time);
    host.dispatch({ type, timeStamp: time, pointerType: 'touch', x: 40, y });
  }
  touch('pointerdown', 0, 90);
  touch('pointermove', 20, 50);
  touch('pointerup', 20, 50);
  const position = frame(80);
  expect(position).toBeGreaterThan(40);
  expect(ui.focus('list')).toBe(true);
  key('ArrowUp');
  expect(frame(90)).toBeLessThan(position);
  expect(frame(800)).toBeCloseTo(position - 48, 5);
});

it('a touch release following a keyboard step only has one owner', async () => {
  const { host, key, frame, at, ui } = await fixture({ touchMomentum: true });
  function touch(type: string, time: number, y: number) {
    at(time);
    host.dispatch({ type, timeStamp: time, pointerType: 'touch', x: 40, y });
  }
  touch('pointerdown', 0, 90);
  touch('pointermove', 20, 50);
  frame(20);
  expect(ui.focus('list')).toBe(true);
  key('ArrowUp');
  touch('pointerup', 25, 50);
  expect(frame(35)).toBeLessThan(40);
  expect(frame(300)).toBeLessThan(40);
  expect(frame(800)).toBe(0);
});

it('keeps a visible focus target onscreen during a seek', async () => {
  const { frame, key, ui } = await fixture();
  expect(key('End')).toBe(true);
  expect(ui.focus('item')).toBe(true);
  expect(frame(800)).toBe(0);
});

it.each(['focus', 'pixel', 'step', 'touch', 'destroy'])(
  'does not overwrite %s during the host clock read',
  async (kind) => {
    const ref = createRef<HostNode>();
    const { ui, host, key, wheel, frame } = await fixture({ ref, touchMomentum: true });
    const node = ref.current!;
    const now = host.scheduler.now;
    host.scheduler.now = () => {
      host.scheduler.now = now;
      if (kind === 'focus') ui.focus('item');
      if (kind === 'pixel') wheel(7, 0);
      if (kind === 'step') key('ArrowDown', true);
      if (kind === 'touch') host.dispatch({ type: 'pointerdown', pointerType: 'touch', timeStamp: 0, x: 50, y: 90 });
      if (kind === 'destroy') ui.destroy();
      return 0;
    };
    expect(key('ArrowDown')).toBe(true);
    if (kind === 'destroy') {
      expect(node.unmounted).toBe(true);
      expect(node.scrollSeek).toBeUndefined();
    } else if (kind === 'touch') {
      host.dispatch({ type: 'pointermove', pointerType: 'touch', timeStamp: 20, x: 50, y: 50 });
      expect(frame(20)).toBe(40);
    } else expect(frame(500)).toBe(kind === 'pixel' ? 7 : kind === 'step' ? 96 : 0);
  },
);

it('a step during a touch cancels only release, not the captured pointer route', async () => {
  const signals: string[] = [];
  const { host, frame, wheel } = await fixture({
    touchMomentum: true,
    onPointerDown: () => signals.push('down'),
    onPointerUp: () => signals.push('up'),
    onPointerCancel: () => signals.push('cancel'),
  });
  const touch = (type: string, timeStamp: number, y: number) =>
    host.dispatch({ type, timeStamp, pointerType: 'touch', x: 50, y });
  touch('pointerdown', 0, 90);
  touch('pointermove', 20, 50);
  expect(frame(20)).toBe(40);
  expect(wheel(1, 1)).toBe(true);
  touch('pointerup', 25, 50);
  expect(signals).toEqual(['down', 'up']);
  expect(frame(800)).toBe(72);
});

it('a new drag can launch after taking over an unfinished step', async () => {
  const { host, frame, key, at } = await fixture({ touchMomentum: true });
  key('PageDown');
  const current = frame(20);
  const touch = (type: string, timeStamp: number, y: number) => {
    at(timeStamp);
    host.dispatch({ type, timeStamp, pointerType: 'touch', x: 50, y });
  };
  touch('pointerdown', 20, 90);
  touch('pointermove', 40, 50);
  touch('pointerup', 40, 50);
  expect(frame(40)).toBeCloseTo(current + 40);
  expect(frame(250)).toBeGreaterThan(100);
});

it('does not start a seek after the key handler moves focus', async () => {
  const { ui, frame, key } = await fixture({
    onKeyDown: () => {
      ui.focus('item');
    },
  });
  expect(key('End')).toBe(false);
  expect(frame(500)).toBe(0);
});

it('settles listener commands without resuming an old destination', async () => {
  const { scroll, frame, key } = await fixture();
  key('End');
  const remove = scroll.subscribe(() => {
    if (scroll.getSnapshot().offset > 100) scroll.scrollTo(12);
  });
  expect(frame(55)).toBe(12);
  remove();
  expect(frame(500)).toBe(12);
});

it('does not move a retained exit or transfer its destination to a replacement', async () => {
  const ref = createRef<HostNode>();
  const { ui, frame, key, render } = await fixture({
    ref,
    exit: { opacity: 0, animation: { type: 'timing', duration: 500, curve: 'linear' } },
  });
  const old = ref.current!;
  key('End');
  const offset = frame(55);
  await new Promise<void>((resolve) => {
    function Empty() {
      useEffect(() => resolve(), []);
      return null;
    }
    ui.render(<Empty />);
  });
  frame(125);
  expect(old.retained).toBe(true);
  expect(old.scrollSeek).toBeUndefined();
  expect(old.scrollY).toBe(offset);
  await render();
  expect(frame(200)).toBe(0);
  expect(ref.current).not.toBe(old);
  expect(frame(1000)).toBe(0);
});
