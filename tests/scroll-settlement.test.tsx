import { readFile } from 'node:fs/promises';
import { createElement, type ReactNode, useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  createHeadlessHost,
  createPortableUI,
  createScrollHandle,
  VirtualList,
  createVirtualListHandle,
  FontBook,
  RecordingRenderer,
  ScrollArea,
  View,
  type ScrollHandle,
  type ViewStyle,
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

it('does not increase the publication budget for an ordinary list role', async () => {
  const { ui, render } = await fixture();
  const handle = createScrollHandle();
  await render(
    <View role="list" scrollHandle={handle} style={{ height: 100, overflow: 'scroll' }}>
      <View style={{ height: 500, flexShrink: 0 }} />
    </View>,
  );
  const stop = handle.subscribe(() => {
    if (handle.getSnapshot().offset < 4) handle.scrollBy(1);
  });
  handle.scrollTo(1);
  expect(() => ui.frame()).toThrow(/publication budget/);
  stop();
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

it('includes trailing in-flow spacing without hiding content or counting absolute margins', async () => {
  const { ui, render } = await fixture();
  const handle = createScrollHandle();
  const measure = async (style: ViewStyle) => {
    await render(
      <ScrollArea label="Content" scrollHandle={handle} style={{ width: 200, height: 100, paddingBottom: 12 }}>
        <View style={{ height: 300, flexShrink: 0, ...style }} />
        <View style={{ display: 'none', height: 900, marginBottom: 900 }} />
      </ScrollArea>,
    );
    handle.scrollTo(1000);
    ui.frame();
    return handle.getSnapshot().offset;
  };
  expect(await measure({ marginBottom: 16 })).toBe(228);
  expect(await measure({ margin: 12, marginY: 8, marginTop: 0 })).toBe(220);
  expect(await measure({ margin: 10, marginY: 6, marginBottom: 0 })).toBe(218);
  expect(await measure({ margin: 10, marginBottom: 'auto' })).toBe(222);
  expect(await measure({ marginBottom: -20 })).toBe(212);
  expect(await measure({ position: 'absolute', top: 20, marginBottom: 100 })).toBe(232);
});

it('resolves percentage margins against the inner width without changing logical extents', async () => {
  const { ui, render } = await fixture();
  const handle = createScrollHandle();
  for (const logical of [false, true]) {
    await render(
      <View style={{ width: 360, paddingX: 20 }}>
        <ScrollArea
          label="Content"
          scrollHandle={handle}
          scrollContent={logical ? { height: 500, origin: 0 } : undefined}
          style={{ height: 100, width: 200, paddingX: '10%', paddingRight: 8 }}
        >
          <View style={{ height: 300, flexShrink: 0, marginBottom: '10%' }} />
        </ScrollArea>
      </View>,
    );
    ui.frame();
    expect(handle.getSnapshot().contentHeight).toBe(logical ? 500 : 316);
  }
});

it('uses Yoga’s available width for percentage margins even when the viewport shrink-wraps', async () => {
  const { ui, render } = await fixture();
  const handle = createScrollHandle();
  for (const width of [400, 300]) {
    await render(
      <View style={{ width, alignItems: 'flex-start' }}>
        <ScrollArea label="Shrink" scrollHandle={handle} style={{ height: 100 }}>
          <View style={{ width: 50, height: 300, flexShrink: 0, marginBottom: '10%' }} />
        </ScrollArea>
      </View>,
    );
    handle.scrollTo(999);
    ui.frame();
    expect(handle.getSnapshot()).toMatchObject({
      viewportWidth: 50,
      contentHeight: 300 + width / 10,
      offset: 200 + width / 10,
    });
  }
});

it('reads margins only for percentage flow edges on a fresh calculation', async () => {
  const { ui, render, layout } = await fixture();
  const margin = vi.spyOn(layout, 'marginBottom');
  const handle = createScrollHandle();
  const scene = (width: number, logical = false) => (
    <ScrollArea
      label="Content"
      scrollHandle={handle}
      style={{ width, height: 100 }}
      scrollContent={logical ? { height: 500, origin: 0 } : undefined}
    >
      <View style={{ height: 20, flexShrink: 0, marginBottom: 10 }} />
      <View style={{ height: 300, flexShrink: 0, marginBottom: '10%' }} />
      <View style={{ height: 900, display: 'none', marginBottom: '20%' }} />
      <View style={{ height: 10, position: 'absolute', marginBottom: '30%' }} />
    </ScrollArea>
  );
  await render(scene(250));
  ui.frame();
  expect(margin).toHaveBeenCalledTimes(1);
  handle.scrollBy(10);
  ui.frame();
  ui.frame();
  expect(margin).toHaveBeenCalledTimes(1);
  await render(scene(300, true));
  ui.frame();
  expect(handle.getSnapshot().contentHeight).toBe(500);
  expect(margin).toHaveBeenCalledTimes(1);
  await render(scene(300));
  ui.frame();
  expect(handle.getSnapshot().contentHeight).toBe(360);
  expect(margin).toHaveBeenCalledTimes(2);
});

it.for(['resolved', 'legacy'])('suppresses margins throughout a display-none subtree (%s)', async (backend) => {
  const { ui, layout } = await fixture();
  const handle = createScrollHandle();
  const margin = vi.spyOn(layout, 'marginBottom');
  if (backend === 'legacy') margin.mockReturnValue(undefined);
  type State = 'visible' | 'ancestor' | 'region' | 'transparent' | 'empty';
  function Scene({ state, ready }: { state: State; ready: () => void }) {
    useLayoutEffect(ready, [ready]);
    return (
      <View style={{ display: state === 'ancestor' ? 'none' : 'flex', opacity: state === 'transparent' ? 0 : 1 }}>
        <View>
          <ScrollArea
            label="Content"
            scrollHandle={handle}
            style={{ width: 200, height: state === 'empty' ? 0 : 100, display: state === 'region' ? 'none' : 'flex' }}
          >
            <View style={{ height: 300, flexShrink: 0, marginBottom: 50 }} />
            <View style={{ height: 10, flexShrink: 0, marginBottom: '10%' }} />
          </ScrollArea>
        </View>
      </View>
    );
  }
  const show = async (state: State) => {
    await new Promise<void>((ready) => ui.render(<Scene state={state} ready={ready} />));
    ui.frame();
    return handle.getSnapshot();
  };
  for (const hidden of ['ancestor', 'region'] as const) {
    expect(await show('visible')).toMatchObject({ contentHeight: 380 });
    handle.scrollTo(25);
    ui.frame();
    expect(handle.getSnapshot().offset).toBe(25);
    margin.mockClear();
    expect(await show(hidden)).toMatchObject({ contentHeight: 0, offset: 0, maxOffset: 0 });
    handle.scrollTo(25);
    ui.frame();
    expect(handle.getSnapshot().offset).toBe(0);
    expect(margin).not.toHaveBeenCalled();
  }
  // Opacity does not remove layout: the command queued while hidden now applies.
  expect(await show('transparent')).toMatchObject({ contentHeight: 380, offset: 25 });
  expect(await show('empty')).toMatchObject({ contentHeight: 380, viewportHeight: 0 });
});

it('settles three finite nested virtual windows on the first frame', async () => {
  const { ui, render } = await fixture();
  const inner = createVirtualListHandle();
  function Rows({ depth }: { depth: number }) {
    return (
      <VirtualList
        label={`Level ${depth}`}
        items={[1]}
        itemHeight={80}
        style={{ height: 80 }}
        handle={depth === 1 ? inner : undefined}
        getItemKey={String}
        getItemLabel={String}
        renderItem={() => (depth === 1 ? <View style={{ height: 80 }} /> : <Rows depth={depth - 1} />)}
      />
    );
  }
  await render(<Rows depth={3} />);
  ui.frame();
  expect(inner.scroll.getSnapshot()).toMatchObject({ connected: true, viewportHeight: 80 });
});

it('drops pre-layout commands when the mounted owner is destroyed', async () => {
  const handle = createScrollHandle();
  const changed = vi.fn();
  handle.subscribe(changed);
  handle.scrollTo(75);
  const first = await fixture();
  await first.render(region(handle));
  first.ui.destroy();
  expect(changed).not.toHaveBeenCalled();
  const second = await fixture();
  await second.render(region(handle));
  second.ui.frame();
  expect(handle.getSnapshot()).toMatchObject({ connected: true, offset: 0 });
});

it.for(['none', 'absolute', 'relative'])(
  'restores the logical offset after a hidden ancestor returns (queued: %s)',
  async (queued) => {
    const { ui } = await fixture();
    const handle = createScrollHandle();
    function Scene({ hidden, ready }: { hidden: boolean; ready: () => void }) {
      useLayoutEffect(ready, [ready]);
      return <View style={{ display: hidden ? 'none' : 'flex' }}>{region(handle)}</View>;
    }
    async function show(hidden: boolean) {
      await new Promise<void>((ready) => ui.render(<Scene hidden={hidden} ready={ready} />));
      ui.frame();
    }
    await show(false);
    handle.scrollTo(60);
    ui.frame();
    expect(handle.getSnapshot().offset).toBe(60);
    await show(true);
    expect(handle.getSnapshot().maxOffset).toBe(0);
    if (queued === 'absolute') handle.scrollTo(120);
    if (queued === 'relative') handle.scrollBy(60);
    ui.frame();
    await show(false);
    expect(handle.getSnapshot().offset).toBe(queued === 'none' ? 60 : 120);
  },
);
