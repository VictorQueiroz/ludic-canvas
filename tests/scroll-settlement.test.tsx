import { readFile } from 'node:fs/promises';
import { createElement, type ReactNode, useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  createHeadlessHost,
  createPortableUI,
  createScrollHandle,
  FontBook,
  RecordingRenderer,
  ScrollArea,
  View,
  type ScrollHandle,
} from '../src/core.ts';
import { YogaLayout } from '../src/wasm/layout.ts';

async function fixture() {
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const ui = createPortableUI({
    host: createHeadlessHost({ width: 400, height: 300 }),
    fonts: new FontBook(),
    renderer: new RecordingRenderer(),
    layout,
    profile: true,
  });
  onTestFinished(() => ui.destroy());
  // The concurrent root subscribes in a passive effect; wait for it rather than a timer.
  function render(children: ReactNode) {
    return new Promise<void>((resolve) => {
      function Ready() {
        useEffect(() => resolve(), []);
        return children;
      }
      ui.render(<Ready />);
    });
  }
  return { ui, layout, render };
}

function region(handle: ScrollHandle, height = 500) {
  return (
    <ScrollArea label="Items" scrollHandle={handle} style={{ width: 100, height: 100 }}>
      <View style={{ height, flexShrink: 0 }} />
    </ScrollArea>
  );
}

it('applies synchronous commands before paint without a React commit, including across regions', async () => {
  const { ui, render } = await fixture();
  const first = createScrollHandle(),
    second = createScrollHandle();
  await render(
    <View>
      {region(first)}
      {region(second)}
    </View>,
  );
  ui.frame();
  const unsubscribe = second.subscribe(() => {
    if (second.getSnapshot().offset === 10) {
      first.scrollTo(60);
      second.scrollBy(20);
    }
  });
  second.scrollTo(10);
  expect(ui.frame().profile?.layoutPasses).toBe(0);
  unsubscribe();
  expect(first.getSnapshot().offset).toBe(60);
  expect(second.getSnapshot().offset).toBe(30);
});

it('settles a second reveal and a resized page on the last publication without an extra layout', async () => {
  const { ui, render } = await fixture();
  const handle = createScrollHandle();
  const observed: number[][] = [];
  function Rows() {
    const { offset, contentHeight } = useSyncExternalStore(handle.subscribe, handle.getSnapshot);
    useLayoutEffect(() => {
      if (!offset) return;
      observed.push([offset, contentHeight]);
      if (offset === 321) handle.scrollTo(387);
    }, [offset, contentHeight]);
    return (
      <ScrollArea label="Page" scrollHandle={handle} style={{ width: 100, height: 100 }}>
        <View style={{ position: 'absolute', top: offset, height: 22 }} />
        <View style={{ height: offset >= 387 ? 1418 : 1000, flexShrink: 0 }} />
      </ScrollArea>
    );
  }
  await render(<Rows />);
  ui.frame();
  handle.scrollTo(321);
  expect(ui.frame().profile?.layoutPasses).toBe(2);
  expect(observed).toEqual([
    [321, 1000],
    [387, 1000],
    [387, 1418],
  ]);
});

it('bounds repeated extent changes by the layout budget', async () => {
  const { ui, layout, render } = await fixture();
  const handle = createScrollHandle();
  function Rows() {
    const { offset, contentHeight } = useSyncExternalStore(handle.subscribe, handle.getSnapshot);
    return region(handle, offset && contentHeight === 200 ? 300 : 200);
  }
  await render(<Rows />);
  const calculate = vi.spyOn(layout, 'calculate');
  handle.scrollTo(10);
  expect(() => ui.frame()).toThrow(/layout budget/);
  expect(calculate).toHaveBeenCalledTimes(3);
});

it('bounds imperative loops, retaining the unreported change for the next frame', async () => {
  const { ui, render } = await fixture();
  const handle = createScrollHandle();
  await render(region(handle));
  ui.frame();
  const observed: number[] = [];
  const unsubscribe = handle.subscribe(() => {
    const { offset } = handle.getSnapshot();
    observed.push(offset);
    if (offset < 4) handle.scrollBy(1);
  });
  handle.scrollTo(1);
  expect(() => ui.frame()).toThrow(/publication budget/);
  expect(observed).toEqual([1, 2, 3]);
  ui.frame();
  unsubscribe();
  expect(observed).toEqual([1, 2, 3, 4]);
});

it.each([true, false])(
  'accepts a final clamped no-op and ignores detached queues (layout reuse: %s)',
  async (reuse) => {
    const { ui, layout, render } = await fixture();
    if (!reuse) Reflect.deleteProperty(layout, 'canReuseLayout');
    const handle = createScrollHandle();
    const detached = createScrollHandle();
    await render(region(handle));
    ui.frame();
    const observed: number[] = [];
    const unsubscribe = handle.subscribe(() => {
      observed.push(handle.getSnapshot().offset);
      handle.scrollBy(1);
      detached.scrollBy(10);
    });
    handle.scrollTo(398);
    expect(ui.frame().profile?.layoutPasses).toBe(reuse ? 0 : 1);
    unsubscribe();
    expect(observed).toEqual([398, 399, 400]);
    expect(detached.getSnapshot().connected).toBe(false);
  },
);
