import { readFile } from 'node:fs/promises';
import { Activity, createRef, useEffect } from 'react';
import type { HostNode } from '../src/runtime/nodes.ts';
import { createMotionHarness } from './support/motion-harness.ts';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  animate,
  createTimeline,
  createHeadlessHost,
  createPortableUI,
  createScrollHandle,
  defaultPlatformMotion,
  FontBook,
  RecordingRenderer,
  ScrollArea,
  View,
  type ViewProps,
  type PresentedTransforms,
} from '../src/core.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { present } from '../src/present.ts';

async function fixture(
  props: ViewProps = {},
  height = 1200,
  parent?: boolean,
  presentation?: () => PresentedTransforms | undefined,
) {
  let now = 0;
  const host = createHeadlessHost({ width: 300, height: 300 }, { clock: { now: () => now } });
  if (presentation) host.presentedTransforms = presentation;
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const ui = createPortableUI({
    host,
    layout,
    renderer: new RecordingRenderer({ version: props.layer || presentation ? 2 : 1, timelines: !!presentation }),
    fonts: new FontBook(),
    retainFrame: true,
  });
  onTestFinished(() => ui.destroy());
  const inner = createScrollHandle(),
    outer = createScrollHandle();
  await new Promise<void>((resolve) => {
    function App() {
      useEffect(() => resolve(), []);
      const list = (
        <ScrollArea
          label="Inner"
          touchMomentum
          {...props}
          scrollHandle={inner}
          style={{ height: 100, width: 200, flexShrink: 0, background: '#123456', ...props.style }}
        >
          <View style={{ height, flexShrink: 0 }}>{props.children}</View>
        </ScrollArea>
      );
      return parent === undefined ? (
        list
      ) : (
        <ScrollArea label="Outer" touchMomentum={parent} scrollHandle={outer} style={{ height: 120, width: 200 }}>
          {list}
          <View style={{ height: 800, flexShrink: 0 }} />
        </ScrollArea>
      );
    }
    ui.render(<App />);
  });
  function frame(at: number) {
    now = at;
    ui.frame();
    return inner.getSnapshot().offset;
  }
  frame(0);
  function event(type: string, time: number, y = 40, other: Record<string, unknown> = {}) {
    now = time;
    host.dispatch({ type, timeStamp: time, pointerType: 'touch', x: 20, y, ...other });
  }
  function flick(end = 'pointerup', at = 50, pointerType = 'touch') {
    event('pointerdown', 0, 90, { pointerType });
    for (let i = 1; i <= 5; i++) event('pointermove', 10 * i, 90 - i * 10, { pointerType });
    event(end, at, 40, { pointerType });
    return frame(at);
  }
  return { host, ui, inner, outer, frame, event, flick };
}

it('integrates bounded decay identically across retained frames and sparse frames', async () => {
  const a = await fixture(),
    b = await fixture();
  expect(a.flick()).toBe(50);
  b.flick();
  for (let t = 60; t < 250; t += 10) a.frame(t);
  const expected = 50 + (Math.pow(0.998, 200) - 1) / Math.log(0.998);
  expect(a.frame(250)).toBeCloseTo(expected, 5);
  expect(b.frame(250)).toBeCloseTo(expected, 5);
  expect(b.frame(250)).toBeCloseTo(expected, 5);
  expect(a.frame(4000)).toBeCloseTo(b.frame(3000), 6);
  expect(a.frame(8000)).toBeCloseTo(50 - 0.98 / Math.log(0.998), 5);
});

it.each(['disabled', 'reduced', 'cancel', 'prevented', 'stale', 'pen', 'pinch', 'paused'])(
  'does not start for %s',
  async (kind) => {
    const { ui, flick, frame, event } = await fixture({
      touchMomentum: kind !== 'disabled',
      onPointerUp: (e) => {
        if (kind === 'prevented') e.preventDefault();
      },
    });
    if (kind === 'reduced') ui.setMotion({ ...defaultPlatformMotion, reducedMotion: true });
    if (kind === 'pinch' || kind === 'paused') {
      event('pointerdown', 0, 90);
      event('pointermove', 20, 40);
      if (kind === 'pinch') event('pointerdown', 21, 70, { pointerId: 2, isPrimary: false });
      else event('pointermove', 200, 40);
      event('pointerup', kind === 'pinch' ? 22 : 210);
    } else
      flick(
        kind === 'cancel' ? 'pointercancel' : 'pointerup',
        kind === 'stale' ? 150 : 50,
        kind === 'pen' ? 'pen' : 'touch',
      );
    expect(frame(300)).toBe(50);
  },
);

it.each(['reduced', 'press', 'blur', 'wheel', 'command'])('ends an active release on %s', async (kind) => {
  const { ui, inner, event, flick, frame } = await fixture();
  flick();
  const before = frame(100);
  expect(before).toBeGreaterThan(50);
  if (kind === 'reduced') ui.setMotion({ ...defaultPlatformMotion, reducedMotion: true });
  if (kind === 'press') event('pointerdown', 101);
  if (kind === 'blur') event('blur', 101);
  if (kind === 'wheel') event('wheel', 101, 40, { deltaY: 8 });
  if (kind === 'command') inner.scrollTo(before);
  expect(frame(200)).toBe(before + (kind === 'wheel' ? 8 : 0));
  expect(frame(500)).toBe(before + (kind === 'wheel' ? 8 : 0));
});

it.each([true, false])('hands off only residual travel to participating parents (parent=%s)', async (parent) => {
  const { flick, frame, outer } = await fixture({}, 180, parent);
  flick();
  expect(frame(250)).toBe(80);
  const distance = (Math.pow(0.998, 200) - 1) / Math.log(0.998);
  expect(outer.getSnapshot().offset).toBeCloseTo(parent ? distance - 30 : 0);
  expect(frame(1000)).toBe(80);
  expect(outer.getSnapshot().offset).toBeCloseTo(parent ? (Math.pow(0.998, 950) - 1) / Math.log(0.998) - 30 : 0);
});

it('caps extreme release speed in either direction', async () => {
  for (const sign of [1, -1]) {
    const { event, frame, inner } = await fixture({}, 5000);
    inner.scrollTo(2000);
    frame(0);
    event('pointerdown', 0, 50);
    event('pointermove', 1, 50 - sign * 30);
    event('pointerup', 1, 50 - sign * 30);
    const travel = (8 * (Math.pow(0.998, 100) - 1)) / Math.log(0.998);
    expect(frame(101)).toBeCloseTo(2000 + sign * (30 + travel), 6);
  }
});

it('accepts no new momentum after a cancelled move or a backwards release clock', async () => {
  const a = await fixture({
    onPointerMove: (e) => {
      if (e.y === 40) e.preventDefault();
    },
  });
  a.flick();
  expect(a.frame(300)).toBe(40);
  const b = await fixture();
  b.flick('pointerup', 25);
  expect(b.frame(300)).toBe(50);
});

it('a modal boundary holds the unconsumed travel', async () => {
  const { flick, frame, outer } = await fixture({ modal: true }, 180, true);
  flick();
  expect(frame(200)).toBe(80);
  expect(outer.getSnapshot().offset).toBe(0);
});

it('settles a synchronous replacement in the same publication and never resumes', async () => {
  const { inner, flick, frame } = await fixture();
  flick();
  const remove = inner.subscribe(() => {
    if (inner.getSnapshot().offset > 70) inner.scrollTo(20);
  });
  expect(frame(150)).toBe(20);
  remove();
  expect(frame(400)).toBe(20);
});

it('resumes frame retention once the release comes to rest', async () => {
  const { ui, frame, flick } = await fixture();
  flick();
  expect(ui.frame(100).drawCalls).toBeGreaterThan(0);
  frame(4000);
  frame(6000);
  expect(ui.frame(6100).drawCalls).toBe(0);
});

it.each(['continue', 'pinch', 'pre-cancelled'])(
  'keeps the transformed touch route after a prevented move: %s',
  async (kind) => {
    const { inner, event, frame } = await fixture({
      layer: true,
      style: { scaleY: 2, anchorY: 0 },
      onPointerMove: (e) => {
        if (e.y === 50 && kind !== 'pre-cancelled') e.preventDefault();
      },
    });
    inner.scrollTo(100);
    frame(0);
    event('pointerdown', 0, 100);
    event('pointermove', 10, 60);
    expect(frame(10)).toBe(120);
    event('pointermove', 20, 50, { defaultPrevented: kind === 'pre-cancelled' });
    expect(frame(20)).toBe(120);
    if (kind === 'pinch') event('pointerdown', 21, 70, { pointerId: 2, isPrimary: false });
    event('pointermove', 30, 40);
    const expected = kind === 'pinch' ? 120 : 130;
    expect(frame(30)).toBe(expected);
    event('pointerup', 40, 40);
    expect(frame(250)).toBe(expected);
  },
);

it.each(['activity', 'display', 'opacity', 'faded', 'combined', 'scale', 'negative', 'collapsed', 'pointerEvents'])(
  'cancels a nested coast without handing off or restarting when an ancestor changes %s',
  async (kind) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const outer = createScrollHandle(),
      inner = createScrollHandle();
    const draw = (hide: boolean) =>
      ui.render(
        <ScrollArea
          touchMomentum
          label="Outer"
          scrollHandle={outer}
          style={{ height: 120, opacity: hide && kind === 'combined' ? 0.05 : 1 }}
        >
          <Activity mode={hide && kind === 'activity' ? 'hidden' : 'visible'}>
            <View
              pointerEvents={hide && kind === 'pointerEvents' ? 'none' : 'auto'}
              style={{
                height: 800,
                display: hide && kind === 'display' ? 'none' : 'flex',
                opacity:
                  hide && kind === 'opacity'
                    ? 0
                    : hide && kind === 'faded'
                      ? 0.001
                      : hide && kind === 'combined'
                        ? 0.05
                        : 1,
                scale: hide && kind === 'scale' ? 0 : hide && kind === 'negative' ? -1 : 1,
                scaleX: hide && kind === 'collapsed' ? -1 : 1,
              }}
            >
              <ScrollArea touchMomentum label="Inner" scrollHandle={inner} style={{ height: 100 }}>
                <View style={{ height: 180 }} />
              </ScrollArea>
            </View>
          </Activity>
        </ScrollArea>,
      );
    await draw(false);
    const touch = (type: string, timeStamp: number, y: number) => {
      ui.clock.set(timeStamp);
      ui.host.dispatch({ type, timeStamp, pointerType: 'touch', x: 20, y });
    };
    touch('pointerdown', 0, 90);
    touch('pointermove', 50, 40);
    touch('pointerup', 50, 40);
    ui.frame();
    const offsets = () => [inner.getSnapshot().offset, outer.getSnapshot().offset];
    expect(offsets()).toEqual([50, 0]);
    ui.clock.set(250);
    await draw(true);
    expect(offsets()).toEqual([50, 0]);
    await draw(false);
    ui.at(500);
    expect(offsets()).toEqual([50, 0]);
  },
);

it('does not resume when an ancestor hides and returns between frame samples', async () => {
  const ref = createRef<HostNode>();
  const { flick, frame, outer } = await fixture({ ref }, 180, true);
  expect(flick()).toBe(50);
  const ancestor = present(present(ref.current, 'mounted node').parent, 'parent');
  ancestor.hidden = true;
  ancestor.hidden = false;
  expect(frame(250)).toBe(50);
  expect(outer.getSnapshot().offset).toBe(0);
});

it('keeps moving when a visible presentation overrides a transparent model', async () => {
  const ref = createRef<HostNode>();
  const { flick, frame } = await fixture({ ref, style: { opacity: 0 } });
  createTimeline(animate(ref, { opacity: [1, 1] }, { type: 'timing', duration: 1000, curve: 'linear' })).play();
  frame(0);
  expect(flick()).toBe(50);
  expect(frame(250)).toBeGreaterThan(200);
});

it.each(['owner', 'ancestor', 'shared', 'visible', 'fallback'])(
  'tracks the current host presentation during a coast: %s',
  async (kind) => {
    const ref = createRef<HostNode>();
    let snapshot: PresentedTransforms | undefined;
    const { frame, flick, outer } = await fixture({ ref, layer: kind === 'ancestor' }, 180, true, () => snapshot);
    const child = present(ref.current, 'mounted node');
    const owner = kind === 'owner' ? child : present(child.parent, 'parent');
    createTimeline(animate(owner, { scale: [1, 0] }, { type: 'timing', duration: 200, curve: 'linear' })).play();
    const visible = [1, 0, 0, 1, 0, 0] as const;
    snapshot = { [owner.id]: visible, [child.id]: visible };
    frame(0);
    expect(present(owner.ctx.timelines, 'timelines').holds(owner)).toBe(true);
    expect(flick()).toBe(50);
    const before = frame(60);
    expect(before).toBeGreaterThan(50);
    const valid = snapshot;
    if (kind === 'fallback') snapshot = undefined;
    else if (kind === 'owner') snapshot = {};
    else if (kind === 'ancestor') snapshot = { [child.id]: visible };
    else if (kind === 'shared') snapshot = { [owner.id]: [0, 0, 0, 0, 0, 0] };
    if (kind === 'visible' || kind === 'fallback') {
      expect(frame(250)).toBe(80);
      expect(outer.getSnapshot().offset).toBeGreaterThan(0);
    } else {
      expect(frame(250)).toBe(before);
      expect(outer.getSnapshot().offset).toBe(0);
      snapshot = valid;
      expect(frame(500)).toBe(before);
      expect(outer.getSnapshot().offset).toBe(0);
    }
  },
);

it('follows a host-visible layer even when the base model is transparent', async () => {
  const ref = createRef<HostNode>();
  const { flick, frame } = await fixture({ ref, style: { opacity: 0 } }, 1200, undefined, () =>
    ref.current ? { [ref.current.id]: [1, 0, 0, 1, 0, 0] } : undefined,
  );
  createTimeline(animate(ref, { opacity: [1, 1] }, { type: 'timing', duration: 1000, curve: 'linear' })).play();
  frame(0);
  expect(
    present(present(ref.current, 'mounted node').ctx.timelines, 'timelines').holds(
      present(ref.current, 'mounted node'),
    ),
  ).toBe(true);
  expect(flick()).toBe(50);
  expect(frame(250)).toBeGreaterThan(200);
});

it.each([
  'blur',
  'tooltip',
  'hover-exit',
  'hover-enter',
  'pointer-down',
  'first-move',
  'pointer-up',
  'hover-release',
  'coast',
])('stops momentum when focus moves to a visible child during %s', async (when) => {
  let focused = false;
  const { ui, event, frame } = await fixture({
    tooltip: 'Drag',
    onHover(hovered) {
      if (when === (hovered ? 'hover-enter' : 'hover-release')) focused = ui.focus('item');
    },
    onPointerDown() {
      if (when === 'pointer-down') focused = ui.focus('item');
    },
    onPointerMove() {
      if (when === 'first-move') focused = ui.focus('item');
    },
    onPointerUp() {
      if (when === 'pointer-up') focused = ui.focus('item');
    },
    children: (
      <>
        <View
          id="prior"
          label="Prior"
          focusable
          onBlur={() => {
            if (when === 'blur') focused = ui.focus('item');
          }}
          onHover={(hovered) => {
            if (!hovered && when === 'hover-exit') focused = ui.focus('item');
          }}
          style={{ width: 100, height: 30 }}
        />
        <View id="item" label="Item" focusable style={{ position: 'absolute', top: 60, width: 100, height: 30 }} />
      </>
    ),
  });
  if (when === 'blur') expect(ui.focus('prior')).toBe(true);
  if (when === 'tooltip' || when === 'hover-exit') event('pointermove', 0, 10, { pointerType: 'mouse' });
  if (when === 'tooltip') {
    expect(ui.tooltips.getSnapshot()?.text).toBe('Drag');
    onTestFinished(
      ui.tooltips.subscribe(() => {
        if (!ui.tooltips.getSnapshot()) focused = ui.focus('item');
      }),
    );
  }
  event('pointerdown', 0, 90);
  event('pointermove', 20, 50);
  expect(frame(20)).toBe(40);
  event('pointerup', 20, 50);
  expect(frame(20)).toBe(40);
  if (when === 'coast') focused = ui.focus('item');
  expect(focused).toBe(true);
  expect(frame(800)).toBe(40);
});

it.each(['held', 'released'])('does not advance a %s unmounted region during its exit', async (phase) => {
  const ref = createRef<HostNode>();
  const { ui, flick, frame, event } = await fixture({
    ref,
    exit: { opacity: 0, animation: { type: 'timing', duration: 500, curve: 'linear' } },
  });
  const node = present(ref.current, 'mounted node');
  if (phase === 'held') {
    event('pointerdown', 0, 90);
    event('pointermove', 50, 40);
    expect(frame(50)).toBe(50);
  } else {
    expect(flick()).toBe(50);
    expect(node.ctx.touchGlide).toBeDefined();
  }
  ui.render(null);
  await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
  if (phase === 'held') event('pointerup', 60, 40);
  frame(80);
  expect(node.retained).toBe(true);
  expect(node.scrollY).toBe(50);
  expect(node.ctx.touchGlide).toBeUndefined();
});

it('respects an explicit scroll command from the release callback', async () => {
  const { inner, event, frame } = await fixture({ onPointerUp: () => inner.scrollTo(80) });
  event('pointerdown', 0, 90);
  event('pointermove', 20, 50);
  expect(frame(20)).toBe(40);
  event('pointerup', 20, 50);
  expect(frame(20)).toBe(80);
  expect(frame(800)).toBe(80);
});

it.each(['wheel', 'command'])('does not relaunch a held drag after a %s', async (kind) => {
  const { inner, event, frame } = await fixture();
  event('pointerdown', 0, 90);
  event('pointermove', 20, 50);
  expect(frame(20)).toBe(40);
  if (kind === 'wheel') event('wheel', 21, 40, { deltaY: 8 });
  else inner.scrollTo(48);
  expect(frame(22)).toBe(48);
  event('pointerup', 25, 50);
  expect(frame(800)).toBe(48);
});

it('drops launch velocity if an ancestor hides and reappears between samples', async () => {
  const ref = createRef<HostNode>();
  const { event, frame } = await fixture({ ref }, 1200, false);
  event('pointerdown', 0, 90);
  event('pointermove', 50, 40);
  expect(frame(50)).toBe(50);
  const parent = present(present(ref.current, 'mounted node').parent, 'parent');
  parent.hidden = true;
  parent.hidden = false;
  event('pointerup', 50, 40);
  expect(frame(250)).toBe(50);
});

it('does not apply a stale move to a replacement contact', async () => {
  const { event, frame } = await fixture({
    onPointerMove(e) {
      if (e.pointerId !== 1) return;
      event('pointercancel', 51, 40, { pointerId: 1 });
      event('pointerdown', 52, 90, { pointerId: 2 });
    },
  });
  event('pointerdown', 0, 90, { pointerId: 1 });
  event('pointermove', 50, 40, { pointerId: 1 });
  expect(frame(53)).toBe(0);
  event('pointermove', 70, 70, { pointerId: 2 });
  expect(frame(70)).toBe(20);
  event('pointerup', 70, 70, { pointerId: 2 });
  expect(frame(250)).toBeGreaterThan(20);
});

it('stops before handing travel to a layer hidden by the current timeline sample', async () => {
  const ref = createRef<HostNode>();
  const { flick, frame } = await fixture({ ref });
  createTimeline(animate(ref, { opacity: [1, 0] }, { type: 'timing', duration: 100, curve: 'linear' })).play();
  frame(0);
  expect(flick()).toBe(50);
  expect(frame(250)).toBe(50);
  expect(present(ref.current, 'mounted node').paintedOpacity).toBe(0);
});

it.each(['enter', 'leave'])('does not overwrite a replacement capture from hover %s', async (phase) => {
  const history: boolean[] = [];
  let replaced = false;
  const { event, frame } = await fixture({
    onHover(hovered) {
      history.push(hovered);
      if (hovered !== (phase === 'enter') || replaced) return;
      replaced = true;
      event('pointercancel', 1, 90, { pointerId: 1 });
      event('pointerdown', 2, 90, { pointerId: 2 });
    },
  });
  event('pointerdown', 0, 90, { pointerId: 1 });
  if (phase === 'leave') event('pointerup', 1, 90, { pointerId: 1 });
  event('pointermove', 22, 50, { pointerId: 2 });
  expect(frame(22)).toBe(40);
  expect(history).toEqual([true, false, true]);
  event('pointerup', 22, 50, { pointerId: 2 });
  expect(frame(250)).toBeGreaterThan(40);
  expect(history).toEqual([true, false, true, false]);
});

it.each(['pointerdown', 'pointermove', 'pointerup'])(
  'stops stale %s bubbling when the child replaces its capture',
  async (type) => {
    const stale: number[] = [];
    let replaced = false;
    function replace() {
      if (replaced) return;
      replaced = true;
      event('pointercancel', 21, 50, { pointerId: 1 });
      event('pointerdown', 22, 90, { pointerId: 2 });
    }
    const { event, frame } = await fixture({
      onPointerDown(e) {
        if (replaced && e.pointerId === 1) stale.push(e.pointerId);
      },
      onPointerMove(e) {
        if (replaced && e.pointerId === 1) stale.push(e.pointerId);
      },
      onPointerUp(e) {
        if (replaced && e.pointerId === 1) stale.push(e.pointerId);
      },
      children: (
        <View
          style={{ height: 100 }}
          onPointerDown={() => {
            if (type === 'pointerdown') replace();
          }}
          onPointerMove={() => {
            if (type === 'pointermove') replace();
          }}
          onPointerUp={() => {
            if (type === 'pointerup') replace();
          }}
        />
      ),
    });
    event('pointerdown', 0, 90, { pointerId: 1 });
    if (!replaced) event('pointermove', 20, 50, { pointerId: 1 });
    if (!replaced) event('pointerup', 20, 50, { pointerId: 1 });
    expect(stale).toEqual([]);
    const start = frame(23);
    event('pointermove', 42, 50, { pointerId: 2 });
    expect(frame(42)).toBe(start + 40);
    event('pointerup', 42, 50, { pointerId: 2 });
    expect(frame(250)).toBeGreaterThan(start + 40);
  },
);

it.each(['cancel', 'replace-visible', 'replace-hidden'])('honors %s during a host coast query', async (kind) => {
  const ref = createRef<HostNode>();
  let hook: (() => boolean) | undefined;
  const { event, frame, flick, outer } = await fixture({ ref, layer: true }, 180, true, () => {
    const current = hook;
    hook = undefined;
    return current?.() ? {} : ref.current ? { [ref.current.id]: [1, 0, 0, 1, 0, 0] } : undefined;
  });
  const node = present(ref.current, 'mounted node');
  expect(flick()).toBe(50);
  const old = present(node.ctx.touchGlide, 'touchGlide');
  expect(node.hitLayer).toBeDefined();
  hook = () => {
    event('blur', 60);
    if (kind !== 'cancel') {
      event('pointerdown', 62, 90);
      event('pointermove', 82, 80);
      event('pointerup', 82, 80);
    }
    return kind === 'replace-hidden';
  };
  old.step(250);
  expect(node.scrollY).toBe(kind === 'cancel' ? 50 : 60);
  expect(outer.getSnapshot().offset).toBe(0);
  expect(node.ctx.touchGlide).not.toBe(old);
  if (kind === 'cancel') expect(node.ctx.touchGlide).toBeUndefined();
  else {
    const replacement = node.ctx.touchGlide;
    expect(replacement).toBeDefined();
    old.interrupt(node);
    old.step(500);
    expect(node.ctx.touchGlide).toBe(replacement);
    expect(node.scrollY).toBe(60);
    expect(frame(100)).toBeGreaterThan(60);
  }
});

it.each(['pointermove', 'pointerup', 'pointercancel'])(
  'rejects stale %s when reading the host placement replaces the route',
  async (type) => {
    let hook: (() => void) | undefined;
    const { event, frame } = await fixture({}, 1200, undefined, () => {
      const current = hook;
      hook = undefined;
      current?.();
      return undefined;
    });
    event('pointerdown', 0, 90, { pointerId: 1 });
    hook = () => {
      event('pointercancel', 21, 50, { pointerId: 1 });
      event('pointerdown', 22, 90, { pointerId: 2 });
    };
    event(type, 20, 50, { pointerId: 1 });
    expect(frame(23)).toBe(0);
    event('pointermove', 42, 50, { pointerId: 2 });
    expect(frame(42)).toBe(40);
    event('pointerup', 42, 50, { pointerId: 2 });
    expect(frame(250)).toBeGreaterThan(40);
  },
);

it('honors focus taken while resolving the initial host placement', async () => {
  let hook: (() => void) | undefined;
  const { ui, event, frame } = await fixture(
    {
      children: (
        <View id="item" label="Item" focusable style={{ position: 'absolute', top: 60, width: 100, height: 30 }} />
      ),
    },
    1200,
    undefined,
    () => {
      const current = hook;
      hook = undefined;
      current?.();
      return undefined;
    },
  );
  let focused = false;
  hook = () => {
    focused = ui.focus('item');
  };
  event('pointerdown', 0, 90);
  expect(focused).toBe(true);
  event('pointermove', 20, 50);
  event('pointerup', 20, 50);
  expect(frame(20)).toBe(40);
  expect(frame(250)).toBe(40);
});

it.each(['blur', 'replace'])('honors a synchronous %s when sampling the release clock', async (kind) => {
  const { host, event, frame } = await fixture();
  event('pointerdown', 0, 90, { pointerId: 1 });
  event('pointermove', 20, 50, { pointerId: 1 });
  expect(frame(20)).toBe(40);
  const now = host.scheduler.now;
  host.scheduler.now = () => {
    host.scheduler.now = now;
    event('blur', 21);
    if (kind === 'replace') event('pointerdown', 22, 90, { pointerId: 2 });
    return 20;
  };
  event('pointerup', 20, 50, { pointerId: 1 });
  if (kind === 'replace') {
    expect(host.hasPointerCapture(2)).toBe(true);
    event('pointermove', 42, 50, { pointerId: 2 });
    expect(frame(42)).toBe(80);
  } else expect(frame(250)).toBe(40);
});

it.each(['pointerdown', 'pointermove', 'pointerup'])(
  'does not apply a stale untimed %s after clock reentry',
  async (type) => {
    const { host, event, frame } = await fixture();
    if (type !== 'pointerdown') event('pointerdown', 0, 90, { pointerId: 1 });
    const now = host.scheduler.now;
    host.scheduler.now = () => {
      host.scheduler.now = now;
      event('pointercancel', 21, 50, { pointerId: 1 });
      event('pointerdown', 22, 90, { pointerId: 2 });
      return 20;
    };
    event(type, 20, 50, { pointerId: 1, timeStamp: undefined });
    expect(host.hasPointerCapture(2)).toBe(true);
    expect(frame(23)).toBe(0);
    event('pointermove', 42, 50, { pointerId: 2 });
    expect(frame(42)).toBe(40);
  },
);

it.each(['hasPointerCapture', 'releasePointer'] as const)('preserves a reused pointer id during %s', async (method) => {
  const hover: boolean[] = [];
  const { host, event, frame } = await fixture({ onHover: (value) => hover.push(value) });
  event('pointerdown', 0, 90, { pointerId: 1 });
  const has = host.hasPointerCapture,
    release = host.releasePointer;
  function replace() {
    host.hasPointerCapture = has;
    host.releasePointer = release;
    event('pointerdown', 22, 90, { pointerId: 1 });
  }
  if (method === 'hasPointerCapture')
    host.hasPointerCapture = (id) => {
      replace();
      return has(id);
    };
  else
    host.releasePointer = (id) => {
      release(id);
      replace();
    };
  event('pointerup', 20, 50, { pointerId: 1 });
  expect(host.hasPointerCapture(1)).toBe(true);
  expect(hover).toEqual([true]);
  event('pointermove', 42, 50, { pointerId: 1 });
  expect(frame(42)).toBe(40);
  event('pointerup', 42, 50, { pointerId: 1 });
  expect(hover).toEqual([true, false]);
  expect(frame(250)).toBeGreaterThan(40);
});

it('gives a second finger precedence during the initial host placement query', async () => {
  let hook: (() => void) | undefined;
  const { host, event, frame } = await fixture({}, 1200, undefined, () => {
    const current = hook;
    hook = undefined;
    current?.();
    return undefined;
  });
  hook = () => event('pointerdown', 1, 50, { pointerId: 2, isPrimary: false });
  event('pointerdown', 0, 90, { pointerId: 1 });
  event('pointermove', 20, 50, { pointerId: 1 });
  expect(host.hasPointerCapture(1)).toBe(false);
  event('pointerup', 20, 50, { pointerId: 1 });
  expect(frame(250)).toBe(0);
});
