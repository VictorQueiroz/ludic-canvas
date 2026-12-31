import { createRef } from 'react';
import { expect, it, onTestFinished } from 'vitest';
import { View, type NodeHandle } from '../src/core.ts';
import { HostNode } from '../src/runtime/nodes.ts';
import { setScrollPosition } from '../src/scroll.ts';
import { createMotionHarness } from './support/motion-harness.ts';

it('keeps the same View and painted scroll position across overflow changes', async () => {
  const ui = createMotionHarness({ width: 100, height: 100 });
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  const render = (scroll: boolean) =>
    ui.render(
      <View ref={ref} style={{ overflow: scroll ? 'scroll' : 'visible' }}>
        <View style={{ height: 300, background: '#123456' }} />
      </View>,
    );
  const plain = (await render(false)).commands.slice();
  const view = ref.current;
  if (!(view instanceof HostNode)) throw new Error('Missing view');
  expect(view).toMatchObject({
    text: '',
    scrollInitialized: false,
    scrollY: 0,
    paintedScrollY: 0,
    overscrollY: 0,
    contentHeight: 0,
    scrollEventQueued: false,
  });
  for (const key of [
    'hiddenScrollOffset',
    'scrollSeek',
    'elastic',
    'scrollDriver',
    'scrollRenderRange',
    'scrollPublishedRange',
    'scrollExtentVersion',
    'scrollSnapshot',
    'thumb',
    'flowShift',
    'anchorShift',
  ] as const)
    expect(view[key]).toBeUndefined();
  Object.assign(view, { scrollY: 0, scrollInitialized: false, scrollSeek: undefined });
  expect(view.scrollPart).toBeUndefined();
  expect(view.tweens).toHaveProperty('owned', undefined);
  await render(true);
  expect(ref.current).toBe(view);
  const moved = (await ui.flush(() => setScrollPosition(view, 45))).commands.slice();
  expect(moved).not.toEqual(plain);
  expect([view.scrollY, view.paintedScrollY]).toEqual([45, 45]);
  expect((await render(false)).commands).toEqual(plain);
  expect(ref.current).toBe(view);
  expect([view.scrollY, view.paintedScrollY]).toEqual([45, 45]);
  expect((await render(true)).commands).toEqual(moved);
  expect(ref.current).toBe(view);
  expect([view.scrollY, view.paintedScrollY]).toEqual([45, 45]);
});

it('transitions from a plain painted position without moving another View', async () => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const first = createRef<NodeHandle>();
  const second = createRef<NodeHandle>();
  const render = (move: boolean) =>
    ui.render(
      <>
        <View
          ref={first}
          style={move ? { translateX: 80 } : undefined}
          transition={move ? { type: 'timing', duration: 100, curve: 'linear' } : undefined}
        />
        <View ref={second} />
      </>,
    );
  await render(false);
  await render(true);
  ui.advance(50);
  if (!(first.current instanceof HostNode && second.current instanceof HostNode)) throw new Error('Missing views');
  expect(first.current.abs.x).toBeCloseTo(40);
  expect(second.current.abs.x).toBe(0);
});
