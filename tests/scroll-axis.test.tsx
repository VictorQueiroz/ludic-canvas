import { readFile } from 'node:fs/promises';
import { type ReactNode, useEffect } from 'react';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  createHeadlessHost,
  createPortableUI,
  createScrollHandle,
  DrawOp,
  FontBook,
  RecordingRenderer,
  ScrollArea,
  View,
  type ViewProps,
} from '../src/core.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { commands } from './support/motion-harness.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';

async function mount(content: ReactNode) {
  let now = 0;
  const host = createHeadlessHost({ width: 300, height: 300 }, { clock: { now: () => now } });
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const renderer = new RecordingRenderer();
  const ui = createPortableUI({ host, layout, renderer, fonts: new FontBook(), retainFrame: true });
  onTestFinished(() => ui.destroy());
  const render = (next: ReactNode) =>
    new Promise<void>((resolve) => {
      function App() {
        useEffect(() => resolve());
        return next;
      }
      ui.render(<App />);
    }).then(() => ui.frame());
  await render(content);
  return {
    host,
    renderer,
    ui,
    render,
    frame(at = now) {
      now = at;
      ui.frame();
    },
    wheel(deltaX: number, deltaY: number, other: Record<string, unknown> = {}) {
      const handled = host.dispatch({ type: 'wheel', x: 20, y: 20, deltaX, deltaY, ...other });
      ui.frame();
      return handled;
    },
    pointer(type: string, x: number, y: number, at = now, pointerType = 'touch') {
      now = at;
      host.dispatch({ type, x, y, timeStamp: at, pointerType });
    },
    key(key: string) {
      const handled = host.dispatch({ type: 'keydown', key });
      ui.frame();
      return handled;
    },
  };
}

/** A 200 x 100 row that is 600 wide, inside a 200 x 200 column that is 800 tall. */
function nested(inner: ViewProps = {}, outer: ViewProps = {}) {
  const row = createScrollHandle();
  const column = createScrollHandle();
  const content = (
    <ScrollArea label="Column" {...outer} scrollHandle={column} style={{ width: 200, height: 200 }}>
      <ScrollArea
        label="Row"
        scrollAxis="horizontal"
        {...inner}
        scrollHandle={row}
        style={{ height: 100, flexShrink: 0 }}
      >
        <View style={{ width: 600, flexShrink: 0 }}>{inner.children}</View>
      </ScrollArea>
      <View style={{ height: 700, flexShrink: 0 }} />
    </ScrollArea>
  );
  return { content, offsets: () => [row.getSnapshot().offset, column.getSnapshot().offset], row, column };
}

describe('a horizontal region', () => {
  it('measures its content along the row, with trailing spacing', async () => {
    const scroll = createScrollHandle();
    const { ui, render } = await mount(
      <ScrollArea
        label="Row"
        scrollAxis="horizontal"
        scrollHandle={scroll}
        initialScrollOffset={(width) => width / 10}
        style={{ width: 200, height: 50, paddingLeft: 5, paddingRight: 20 }}
      >
        <View style={{ width: 150, flexShrink: 0 }} />
        <View style={{ width: 150, flexShrink: 0, marginRight: 30 }} />
      </ScrollArea>,
    );
    expect(scroll.getSnapshot()).toMatchObject({
      axis: 'horizontal',
      mode: 'canvas',
      offset: 20,
      viewportWidth: 200,
      viewportHeight: 50,
      contentWidth: 355,
      contentHeight: 50,
      maxOffset: 155,
    });
    scroll.scrollTo(1000);
    ui.frame();
    expect(scroll.getSnapshot().offset).toBe(155);
    // The same offset along the other axis would be meaningless.
    await render(
      <ScrollArea label="Row" scrollHandle={scroll} style={{ width: 200, height: 50 }}>
        <View style={{ height: 500, flexShrink: 0 }} />
      </ScrollArea>,
    );
    expect(scroll.getSnapshot()).toMatchObject({ axis: 'vertical', contentWidth: 200, contentHeight: 500, offset: 0 });
  });

  it('moves its content sideways and draws its thumb along the bottom, which can be dragged', async () => {
    const scroll = createScrollHandle();
    const { ui, renderer, pointer, frame } = await mount(
      <ScrollArea
        label="Row"
        scrollAxis="horizontal"
        scrollHandle={scroll}
        style={{ width: 200, height: 50, alignItems: 'flex-start' }}
      >
        <View style={{ width: 400, height: 10, flexShrink: 0, background: '#ff0000' }} />
      </ScrollArea>,
    );
    const rects = () => commands(present(renderer.frame, 'frame'), DrawOp.Rect);
    const [content, thumb] = [nth(rects(), 0), nth(rects(), 1)];
    expect(Array.from(content.slice(1, 5))).toEqual([0, 0, 400, 10]);
    expect(thumb[1]).toBe(2);
    expect(thumb[3]).toBe(96);
    expect(thumb[2]).toBeGreaterThan(35);
    pointer('pointermove', 50, 45, 0, 'mouse');
    pointer('pointerdown', 50, 45, 0, 'mouse');
    pointer('pointermove', 100, 45, 0, 'mouse');
    pointer('pointerup', 100, 45, 0, 'mouse');
    frame();
    expect(scroll.getSnapshot().offset).toBe(100);
    expect(nth(rects(), 0)[1]).toBe(-100);
    ui.frame();
  });

  it('measures percentage padding of an absolute region against its whole parent', async () => {
    const scroll = createScrollHandle();
    await mount(
      <View style={{ width: 400, height: 100, paddingX: 50 }}>
        <ScrollArea
          label="Row"
          scrollAxis="horizontal"
          scrollHandle={scroll}
          style={{ position: 'absolute', left: 0, top: 0, width: 200, height: 50, paddingRight: '10%' }}
        >
          <View style={{ width: 500, flexShrink: 0 }} />
        </ScrollArea>
      </View>,
    );
    expect(scroll.getSnapshot()).toMatchObject({ contentWidth: 540, maxOffset: 340 });
  });

  it('refuses arrangements that only work vertically', async () => {
    const show = (props: ViewProps) =>
      mount(<ScrollArea label="Row" scrollAxis="horizontal" {...props} style={{ width: 100, height: 50 }} />);
    await expect(show({ scrollMode: 'native' })).rejects.toThrow(/canvas/);
    await expect(show({ scrollContent: { height: 10, origin: 0 } })).rejects.toThrow(/vertical/);
  });
});

describe('a horizontal region inside a vertical one', () => {
  it('sends each wheel event to the axis it mostly points along', async () => {
    const { content, offsets } = nested();
    const { wheel } = await mount(content);
    expect(wheel(30, 2)).toBe(true);
    expect(offsets()).toEqual([30, 0]);
    expect(wheel(-3, 40)).toBe(true);
    expect(offsets()).toEqual([30, 40]);
    // A mouse wheel turns with Shift, on platforms that do not do it themselves.
    expect(wheel(0, 50, { shiftKey: true })).toBe(true);
    expect(offsets()).toEqual([80, 40]);
    expect(wheel(-500, 0)).toBe(true);
    expect(wheel(-10, 1)).toBe(false);
    expect(offsets()).toEqual([0, 40]);
  });

  it('gives a touch drag to the region along its direction, and keeps it there', async () => {
    const { content, offsets } = nested();
    const { pointer, frame } = await mount(content);
    pointer('pointerdown', 100, 50);
    pointer('pointermove', 60, 45);
    pointer('pointermove', 50, 0);
    pointer('pointerup', 50, 0);
    frame();
    expect(offsets()).toEqual([50, 0]);
    pointer('pointerdown', 100, 80);
    pointer('pointermove', 95, 40);
    pointer('pointermove', 20, 30);
    pointer('pointerup', 20, 30);
    frame();
    expect(offsets()).toEqual([50, 50]);
  });

  it.each([
    ['row', 0],
    ['column', 1],
  ] as const)('coasts the %s after a flick along it', async (_name, moved) => {
    const { content, offsets } = nested({ touchMomentum: true }, { touchMomentum: true });
    const { pointer, frame } = await mount(content);
    const drag = (type: string, by: number, time: number) =>
      moved ? pointer(type, 100, 82 - by, time) : pointer(type, 180 - by, 50, time);
    drag('pointerdown', 0, 0);
    for (let i = 1; i <= 4; i++) drag('pointermove', i * 20, i * 10);
    drag('pointerup', 80, 40);
    frame(40);
    expect(offsets()[moved]).toBe(80);
    frame(200);
    expect(offsets()[moved]).toBeGreaterThan(100);
    expect(offsets()[1 - moved]).toBe(0);
  });

  it('coasts the column after a flick with a single move', async () => {
    const { content, offsets } = nested({ touchMomentum: true }, { touchMomentum: true });
    const { pointer, frame } = await mount(content);
    pointer('pointerdown', 100, 80, 0);
    pointer('pointermove', 98, 30, 16);
    pointer('pointerup', 98, 30, 20);
    frame(20);
    const released = nth(offsets(), 1);
    frame(120);
    expect(nth(offsets(), 1)).toBeGreaterThan(released);
    expect(nth(offsets(), 0)).toBe(0);
  });

  it('takes sideways arrows and leaves the vertical keys to the region around it', async () => {
    const { content, offsets } = nested({ keyboardScroll: true }, { keyboardScroll: true });
    const { key } = await mount(content);
    key('Tab');
    key('Tab');
    expect(key('ArrowRight')).toBe(true);
    expect(offsets()).toEqual([48, 0]);
    expect(key('ArrowDown')).toBe(true);
    expect(key('PageDown')).toBe(true);
    expect(offsets()).toEqual([48, 218]);
    expect(key('Home')).toBe(true);
    expect(offsets()).toEqual([48, 0]);
    key('ArrowLeft');
    expect(key('ArrowLeft')).toBe(false);
  });

  it('takes the page keys when there is nothing vertical to scroll', async () => {
    const scroll = createScrollHandle();
    const { key } = await mount(
      <ScrollArea
        label="Row"
        scrollAxis="horizontal"
        keyboardScroll
        scrollHandle={scroll}
        style={{ width: 200, height: 50 }}
      >
        <View style={{ width: 600, flexShrink: 0 }} />
      </ScrollArea>,
    );
    key('Tab');
    key('PageDown');
    expect(scroll.getSnapshot().offset).toBe(170);
    key('End');
    expect(scroll.getSnapshot().offset).toBe(400);
    expect(key('ArrowDown')).toBe(false);
  });

  it('reveals focus along both axes', async () => {
    const button = (label: string, left: number) => (
      <View
        focusable
        label={label}
        onPress={() => {}}
        style={{ position: 'absolute', left, top: 10, width: 50, height: 20 }}
      />
    );
    const { content, offsets, column } = nested({
      children: (
        <>
          {button('First', 0)}
          {button('Last', 500)}
        </>
      ),
    });
    const { key, frame } = await mount(content);
    key('Tab');
    expect(offsets()).toEqual([0, 0]);
    column.scrollTo(150);
    frame();
    key('Tab');
    frame();
    expect(offsets()).toEqual([350, 10]);
    key('Tab');
    frame();
    expect(offsets()).toEqual([0, 10]);
  });
});
