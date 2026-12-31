import { readFile } from 'node:fs/promises';
import { Activity, createRef, useEffect, type ReactNode } from 'react';
import type { HostNode } from '../src/runtime/nodes.ts';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  createHeadlessHost,
  createPortableUI,
  createScrollHandle,
  defaultPlatformMotion,
  FontBook,
  RecordingRenderer,
  ScrollArea,
  TextInput,
  View,
  type PresentedTransforms,
  type ViewProps,
} from '../src/core.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { present } from '../src/present.ts';

async function fixture(
  props: ViewProps = {},
  wrap: (child: ReactNode) => ReactNode = (child) => child,
  placement?: () => PresentedTransforms | undefined,
  content?: ReactNode,
) {
  let now = 0;
  const host = createHeadlessHost({ width: 300, height: 300 }, { clock: { now: () => now } });
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  if (placement) host.presentedTransforms = placement;
  const renderer = new RecordingRenderer({ version: placement ? 2 : 1 });
  const ui = createPortableUI({
    host,
    layout,
    renderer,
    fonts: new FontBook(),
    retainFrame: true,
  });
  onTestFinished(() => ui.destroy());
  const scroll = createScrollHandle();
  function Region({ ready, height, options }: { ready: () => void; height: number; options: ViewProps }) {
    useEffect(() => ready(), [ready]);
    return wrap(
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
          {content}
          <View label="Item" id="item" focusable style={{ position: 'absolute', top: 60, width: 100, height: 30 }} />
        </View>
      </ScrollArea>,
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
    renderer,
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
    const node = present(ref.current, 'mounted node');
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
  const old = present(ref.current, 'mounted node');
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

it.each(['frame', 'between frames', 'reduced', 'retry'])(
  'interrupts an Activity descendant during %s',
  async (mode) => {
    let hidden = false;
    const { frame, key, render, scroll, ui, renderer } = await fixture({}, (child) => (
      <Activity mode={hidden ? 'hidden' : 'visible'}>
        <View>
          <View>{child}</View>
        </View>
      </Activity>
    ));
    expect(key('End')).toBe(true);
    const position = frame(20);
    expect(position).toBeGreaterThan(0);
    expect(position).toBeLessThan(500);
    const changes: number[] = [];
    onTestFinished(scroll.subscribe(() => changes.push(scroll.getSnapshot().offset)));
    hidden = true;
    await render();
    if (mode === 'reduced') ui.setMotion({ ...defaultPlatformMotion, reducedMotion: true });
    if (mode === 'retry') {
      vi.spyOn(renderer, 'submit').mockImplementationOnce(() => {
        throw new Error('rejected');
      });
      expect(() => frame(100)).toThrow('rejected');
    }
    if (mode !== 'between frames') expect(frame(100)).toBe(position);
    hidden = false;
    await render();
    expect(frame(500)).toBe(position);
    expect(changes).toEqual([]);
  },
);

it.each(['activity', 'display'])('rejects stale wheel and keyboard targets under %s before repaint', async (kind) => {
  let hidden = false;
  const { key, wheel, frame, render } = await fixture({}, (child) => (
    <Activity mode={hidden && kind === 'activity' ? 'hidden' : 'visible'}>
      <View style={{ display: hidden && kind === 'display' ? 'none' : 'flex' }}>
        <View>{child}</View>
      </View>
    </Activity>
  ));
  hidden = true;
  await render();
  expect(key('End')).toBe(false);
  expect(wheel(2, 1)).toBe(false);
  hidden = false;
  await render();
  expect(frame(500)).toBe(0);
});

it('does not revive a step whose ancestor hides and reappears during the clock query', async () => {
  const ref = createRef<HostNode>();
  const { frame, key, host } = await fixture({}, (child) => (
    <View ref={ref}>
      <View>{child}</View>
    </View>
  ));
  const now = host.scheduler.now;
  host.scheduler.now = () => {
    host.scheduler.now = now;
    present(ref.current, 'mounted node').hidden = true;
    present(ref.current, 'mounted node').hidden = false;
    return 0;
  };
  key('End');
  expect(frame(500)).toBe(0);
});

it.each(['opacity', 'scale', 'scaleX', 'scaleY'])(
  'stops when a containing layer collapses via %s',
  async (property) => {
    let hidden = false;
    const { frame, key, render } = await fixture({}, (child) => (
      <View style={{ [property]: hidden ? 0 : 1 }}>
        <View>{child}</View>
      </View>
    ));
    key('End');
    const position = frame(20);
    hidden = true;
    await render();
    expect(frame(100)).toBe(position);
    hidden = false;
    await render();
    expect(frame(500)).toBe(position);
  },
);

it.each(['missing', 'collapsed', 'reentrant'])(
  'stops at a %s host placement without overwriting newer input',
  async (kind) => {
    const ref = createRef<HostNode>();
    let hide = false;
    let replace: (() => void) | undefined;
    const { key, frame, wheel } = await fixture(
      {},
      (child) => (
        <View ref={ref} layer>
          <View>{child}</View>
        </View>
      ),
      () => {
        const pending = replace;
        replace = undefined;
        pending?.();
        if (!ref.current) return undefined;
        if (hide && kind === 'missing') return {};
        return { [ref.current.id]: hide ? [0, 0, 0, 0, 0, 0] : [1, 0, 0, 1, 0, 0] };
      },
    );
    expect(key('End')).toBe(true);
    const position = frame(20);
    expect(position).toBeGreaterThan(0);
    if (kind === 'reentrant')
      replace = () => {
        wheel(7, 0);
      };
    else hide = true;
    const expected = kind === 'reentrant' ? position + 7 : position;
    expect(frame(100)).toBe(expected);
    hide = false;
    expect(frame(500)).toBe(expected);
  },
);

it('does not submit or reactivate a seek if the host tears down during a placement query', async () => {
  const ref = createRef<HostNode>();
  let teardown: (() => void) | undefined;
  const { ui, key, frame, renderer } = await fixture(
    { ref, layer: true },
    (child) => child,
    () => {
      const pending = teardown;
      teardown = undefined;
      pending?.();
      return ref.current ? { [ref.current.id]: [1, 0, 0, 1, 0, 0] } : undefined;
    },
  );
  const node = present(ref.current, 'mounted node');
  key('End');
  const position = frame(20);
  const submit = vi.spyOn(renderer, 'submit');
  teardown = () => ui.destroy();
  frame(100);
  expect(node.unmounted).toBe(true);
  expect(node.scrollSeek).toBeUndefined();
  expect(node.scrollY).toBe(position);
  expect(submit).not.toHaveBeenCalled();
});

it('allows a subscriber to tear down the root while a step is publishing', async () => {
  const { ui, scroll, frame, key, renderer } = await fixture();
  const submit = vi.spyOn(renderer, 'submit');
  key('End');
  const remove = scroll.subscribe(() => ui.destroy());
  frame(20);
  remove();
  expect(submit).not.toHaveBeenCalled();
  expect(scroll.getSnapshot().connected).toBe(false);
});

it.each([2, 4])('samples the running trajectory once across %i nested keys', async (count) => {
  const nested = await fixture(),
    sequential = await fixture();
  for (const region of [nested, sequential]) {
    region.key('End');
    region.at(55);
  }
  for (let i = 0; i < count; i++) sequential.key('ArrowUp', true);
  const clock = nested.host.scheduler.now;
  let remaining = count - 1;
  nested.host.scheduler.now = () => {
    if (remaining > 0) {
      remaining--;
      nested.key('ArrowUp', true);
    }
    return clock();
  };
  nested.key('ArrowUp');
  nested.host.scheduler.now = clock;
  expect(nested.frame(110)).toBeCloseTo(sequential.frame(110), 6);
  expect(nested.frame(600)).toBe(500 - count * 48);
});

it.each(['inner failure', 'outer failure', 'cancellation', 'reduced'])(
  'keeps the newest valid target after %s during retargeting',
  async (mode) => {
    const ref = createRef<HostNode>();
    const { host, frame, key, ui, wheel } = await fixture({ ref });
    const error = new Error('clock failure');
    const reports: unknown[] = [];
    present(ref.current, 'mounted node').ctx.onError = (reason) => reports.push(reason);
    key('End');
    const clock = host.scheduler.now;
    host.scheduler.now = () => {
      host.scheduler.now = () => {
        host.scheduler.now = clock;
        if (mode === 'inner failure') throw error;
        if (mode === 'cancellation') wheel(7, 0);
        if (mode === 'reduced') ui.setMotion({ ...defaultPlatformMotion, reducedMotion: true });
        return 55;
      };
      key('ArrowUp', true);
      if (mode === 'outer failure') throw error;
      return 55;
    };
    key('ArrowUp');
    expect(reports).toEqual(mode.endsWith('failure') ? [error] : []);
    const target = mode === 'inner failure' ? 452 : 404;
    const sample = 500 * (1 - 1 / Math.E);
    expect(frame(110)).toBeCloseTo(
      mode === 'cancellation' ? 7 : mode === 'reduced' ? target : target + (sample - target) / Math.E,
      6,
    );
    expect(frame(600)).toBe(mode === 'cancellation' ? 7 : target);
  },
);

it.each([55, 500])(
  'a reentrant frame at %i samples the old motion without dropping the reserved step',
  async (time) => {
    const { ui, host, key, scroll, frame } = await fixture();
    key('End');
    const clock = host.scheduler.now;
    host.scheduler.now = () => {
      host.scheduler.now = clock;
      ui.frame(time);
      return time - 10;
    };
    key('ArrowUp');
    const position = time === 55 ? 500 * (1 - 1 / Math.E) : 500;
    expect(scroll.getSnapshot().offset).toBeCloseTo(position, 6);
    expect(frame(time)).toBeCloseTo(position, 6);
    expect(frame(time + 55)).toBeCloseTo(452 + (position - 452) / Math.E, 6);
    expect(frame(time + 600)).toBe(452);
  },
);

it.each([NaN, Infinity])(
  'rejects an invalid host time (%s) without poisoning the previous trajectory',
  async (timestamp) => {
    const ref = createRef<HostNode>();
    const { host, key, frame } = await fixture({ ref });
    const errors: unknown[] = [];
    present(ref.current, 'mounted node').ctx.onError = (reason) => errors.push(reason);
    key('End');
    const clock = host.scheduler.now;
    host.scheduler.now = () => timestamp;
    key('ArrowUp');
    host.scheduler.now = clock;
    expect(frame(55)).toBeCloseTo(500 * (1 - 1 / Math.E), 6);
    expect(frame(600)).toBe(500);
    expect(errors).toHaveLength(1);
  },
);

it('keeps a nested discrete wheel step if the outer placement query then fails', async () => {
  const ref = createRef<HostNode>();
  let hook: (() => void) | undefined;
  const { frame, key, wheel, at } = await fixture(
    { ref, layer: true },
    (child) => child,
    () => {
      const current = hook;
      hook = undefined;
      current?.();
      return ref.current ? { [ref.current.id]: [1, 0, 0, 1, 0, 0] } : undefined;
    },
  );
  const error = new Error('placement rejected');
  const reports: unknown[] = [];
  present(ref.current, 'mounted node').ctx.onError = (reason) => reports.push(reason);
  key('End');
  at(55);
  hook = () => {
    wheel(-1, 1);
    throw error;
  };
  key('ArrowUp');
  expect(reports).toEqual([error]);
  expect(frame(110)).toBeCloseTo(420 + (500 * (1 - 1 / Math.E) - 420) / Math.E, 6);
  expect(frame(600)).toBe(420);
});

it.each(['edit', 'composition', 'compositionend', 'ArrowLeft', 'PageDown', 'draft', 'native navigation'])(
  'yields a pending line step to portable editor %s without consuming navigation',
  async (action) => {
    const onValueChange = vi.fn();
    const { ui, host, key, wheel, frame } = await fixture(
      {},
      undefined,
      undefined,
      <TextInput id="editor" label="Editor" value="" onValueChange={onValueChange} />,
    );
    expect(ui.focus('editor')).toBe(true);
    const id = present(
      host.semantics.find((n) => n.id === 'editor'),
      'semantics match',
    ).key;
    expect(wheel(2, 1)).toBe(true);
    const offset = frame(20);
    expect(offset).toBeGreaterThan(0);
    if (action === 'native navigation') {
      host.dispatch({ type: 'editorNavigation', key: id + 1 });
      const later = frame(35);
      expect(later).toBeGreaterThan(offset);
      expect(host.dispatch({ type: 'editorNavigation', key: id })).toBe(false);
      expect(frame(1000)).toBe(later);
      expect(onValueChange).not.toHaveBeenCalled();
      return;
    }
    if (action === 'composition') host.dispatch({ type: 'composition', text: 'a', start: 0, length: 1 });
    else if (action === 'compositionend') host.dispatch({ type: 'compositionend', key: id, value: 'a' });
    else if (action === 'edit' || action === 'draft')
      host.dispatch({ type: 'edit', key: id, value: 'a', composing: action === 'draft' });
    else expect(key(action)).toBe(false);
    expect(frame(1000)).toBe(offset);
  },
);

it.each(['pixel', 'phase', 'momentum', 'touch', 'mouse', 'discrete'])(
  'interrupts an outer destination when an inner viewport owns %s input',
  async (action) => {
    const inner = createScrollHandle();
    const { frame, key, wheel, host } = await fixture(
      {},
      undefined,
      undefined,
      <ScrollArea
        label="Inner"
        scrollHandle={inner}
        smoothScrollSteps
        style={{ position: 'absolute', top: 150, width: 140, height: 90 }}
      >
        <View style={{ height: 400, flexShrink: 0 }} />
      </ScrollArea>,
    );
    key('End');
    const before = frame(20);
    expect(before).toBeGreaterThan(150);
    if (action === 'touch' || action === 'mouse')
      host.dispatch({ type: 'pointerdown', pointerType: action, x: 50, y: 50 });
    else
      expect(
        wheel(
          1,
          action === 'pixel' ? 0 : 1,
          action === 'phase' ? { phase: 'changed' } : action === 'momentum' ? { momentumPhase: 'changed' } : {},
        ),
      ).toBe(true);
    expect(frame(1000)).toBe(before);
    expect(inner.getSnapshot().offset).toBe(action === 'touch' || action === 'mouse' ? 0 : action === 'pixel' ? 1 : 32);
  },
);

it('retains the outer destination when a line wheel chains through an inner boundary', async () => {
  const { frame, key, wheel } = await fixture(
    {},
    undefined,
    undefined,
    <ScrollArea label="Inner" style={{ position: 'absolute', top: 150, width: 140, height: 90 }}>
      <View style={{ height: 400, flexShrink: 0 }} />
    </ScrollArea>,
  );
  key('End');
  expect(frame(20)).toBeGreaterThan(150);
  expect(wheel(-1, 1)).toBe(true);
  expect(frame(1000)).toBe(468);
});

it.each(['touch', 'momentum', 'thumb', 'return'])(
  'a captured %s can reclaim a viewport after a keyboard step',
  async (action) => {
    const inner = createScrollHandle();
    const { ui, host, key, frame } = await fixture(
      {},
      undefined,
      undefined,
      <ScrollArea
        label="Inner"
        scrollHandle={inner}
        touchMomentum={action === 'momentum'}
        style={{ width: 140, height: 90 }}
      >
        <View style={{ height: 400, flexShrink: 0 }} />
      </ScrollArea>,
    );
    const thumb = action === 'thumb';
    const send = (type: 'pointerdown' | 'pointermove', y: number) =>
      host.dispatch({ type, pointerType: thumb ? 'mouse' : 'touch', x: thumb ? 133 : 50, y, buttons: 1 });
    if (thumb) send('pointermove', 10);
    send('pointerdown', thumb ? 10 : 70);
    send('pointermove', thumb ? 25 : 50);
    expect(frame(10)).toBe(0);
    expect(inner.getSnapshot().offset).toBeGreaterThan(0);
    expect(ui.focus('list')).toBe(true);
    expect(key('End')).toBe(true);
    const at = frame(12);
    expect(at).toBeGreaterThan(0);
    send('pointermove', thumb ? 45 : action === 'return' ? 66 : 30);
    expect(frame(500)).toBe(at);
    if (!thumb) expect(inner.getSnapshot().offset).toBe(action === 'return' ? 4 : 40);
  },
);
