import { readFile } from 'node:fs/promises';
import { createRef } from 'react';
import { expect, onTestFinished, test, vi } from 'vitest';
import {
  createHeadlessHost,
  createPortableUI,
  createScrollHandle,
  FontBook,
  ScrollArea,
  TextInput,
  View,
  type NodeHandle,
} from '../src/core.ts';
import { compositorBridge, NativeCompositor } from '../src/platform/native-compositor.ts';
import { present } from '../src/present.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { last } from './support/narrow.ts';

const wasm = readFile(new URL('../assets/layout.wasm', import.meta.url));
const kinds = { commit: 1, release: 3, scrollTo: 5 };

/** A root of 100 x 100 points, each two pixels, whose host only records what its compositor is told. */
async function root(rows = 20) {
  let clock = 0;
  const sent: number[][] = [];
  const regions: number[][] = [];
  const fields: { sequence: number; rows: number[] }[] = [];
  let results: number[] = [];
  const bridge = present(
    compositorBridge({
      compositorVersion: 1,
      compositorSend: (_surface, message) => {
        sent.push([...message]);
      },
      compositorResults() {
        const taken = results;
        results = [];
        return taken.length ? Float64Array.from(taken) : undefined;
      },
      compositorRegions: (_surface, next) => {
        regions.push([...next]);
      },
      compositorFields: (_surface, sequence, next) => {
        fields.push({ sequence, rows: [...next] });
      },
    }),
    'bridge',
  );
  const compositor = new NativeCompositor(bridge, 1, () => clock);
  const host = createHeadlessHost({ width: 100, height: 100, scale: 2 }, { clock: { now: () => clock } });
  host.presentedTransforms = () => compositor.presentedTransforms();
  const { size, syncSemantics } = host;
  host.size = () => {
    compositor.settle(() => undefined);
    return size();
  };
  host.syncSemantics = (nodes) => {
    compositor.placeFields(nodes);
    syncSemantics(nodes);
  };
  const ui = createPortableUI({
    host,
    layout: await YogaLayout.load(new Uint8Array(await wasm)),
    renderer: compositor.renderer,
    fonts: new FontBook(),
    retainFrame: true,
    presentation: compositor.presentation,
    hostedScrolls: compositor.scrolls,
  });
  onTestFinished(() => ui.destroy());
  const scroll = createScrollHandle();
  const mounted = createRef<NodeHandle>();
  const render = (color = '#ff0000') =>
    ui.render(
      <View ref={mounted} style={{ width: 100, height: 100 }}>
        <ScrollArea label="Rows" scrollHandle={scroll} style={{ width: 100, height: 80 }}>
          {Array.from({ length: rows }, (_, row) => (
            <View key={row} style={{ height: 20, flexShrink: 0, background: color }}>
              {row === 2 && (
                <TextInput label="Field" value="" onValueChange={() => undefined} style={{ width: 50, height: 20 }} />
              )}
            </View>
          ))}
        </ScrollArea>
      </View>,
    );
  const frame = () => {
    clock += 16;
    ui.frame(clock);
  };
  render();
  await vi.waitFor(() => expect(mounted.current).not.toBeNull(), { interval: 2 });
  for (let i = 0; i < 3; i++) frame();
  const layer = present(last(regions)[0], 'layer');
  return {
    ...{ compositor, fields, frame, host, layer, regions, render, scroll, sent },
    now: () => clock,
    of: (kind: number) => sent.filter((message) => message[0] === kind),
    /** What the compositor says about a region that the window has scrolled, in pixels. */
    scrolled(offset: number, time = clock) {
      results.push(4, layer, 1, offset, 0, time, 0);
    },
    tell: (...result: number[]) => {
      results.push(...result);
    },
  };
}

test('gives the window its regions, and the compositor how far each can go', async () => {
  const { layer, regions, of } = await root();
  expect(last(regions)).toEqual([layer, 0, 0, 100, 80, 400, 0]);
  // One region, along y, for 320 points of two pixels.
  expect(last(of(kinds.commit)).slice(-4)).toEqual([1, layer, 1, 640]);
});

test('sends nothing for a frame that shows the same', async () => {
  const { frame, sent } = await root();
  const before = sent.length;
  for (let i = 0; i < 100; i++) frame();
  expect(sent).toHaveLength(before);
});

test('hears how far the window has scrolled, without another picture or moving the field', async () => {
  const { frame, scroll, scrolled, of, fields } = await root();
  const commits = of(kinds.commit).length;
  const places = fields.length;
  scrolled(60);
  frame();
  frame();
  expect(scroll.getSnapshot().offset).toBe(30);
  expect(of(kinds.scrollTo)).toEqual([]);
  expect(of(kinds.commit)).toHaveLength(commits);
  // The field belongs where it is without any scrolling, and the window moves it.
  expect(fields).toHaveLength(places);
});

test('an offset from the application wins over input from before it', async () => {
  const { frame, scroll, scrolled, now, of, layer } = await root();
  const before = now();
  scroll.scrollTo(50);
  frame();
  frame();
  expect(last(of(kinds.scrollTo)).slice(0, 4)).toEqual([5, layer, 1, 100]);
  scrolled(6, before);
  frame();
  expect(scroll.getSnapshot().offset).toBe(50);
  scrolled(104);
  frame();
  expect(scroll.getSnapshot().offset).toBe(52);
});

test('a region stays where it is when the window moves to a display with other pixels', async () => {
  const { frame, host, scroll, scrolled, of, layer, now } = await root();
  const before = now();
  scrolled(200);
  frame();
  expect(scroll.getSnapshot().offset).toBe(100);
  host.resize(100, 100, 1);
  frame();
  frame();
  expect(last(of(kinds.scrollTo)).slice(0, 4)).toEqual([5, layer, 1, 100]);
  expect(scroll.getSnapshot().offset).toBe(100);
  // What the window reported in the old pixels comes too late.
  scrolled(210, before);
  frame();
  expect(scroll.getSnapshot().offset).toBe(100);
  scrolled(110);
  frame();
  expect(scroll.getSnapshot().offset).toBe(110);
  expect(of(kinds.scrollTo)).toHaveLength(1);
});

test('places a field in its layer for the picture that shows it', async () => {
  const { layer, fields, of } = await root();
  const { sequence, rows } = last(fields);
  expect(rows.slice(1)).toEqual([layer, 0, 40]);
  expect(sequence).toBeLessThanOrEqual(present(last(of(kinds.commit))[1], 'sequence'));
});

test('paints two screens around what shows of long content', async () => {
  const { of, frame, scrolled } = await root(1000);
  const commits = of(kinds.commit).length;
  scrolled(2 * 30);
  frame();
  expect(of(kinds.commit)).toHaveLength(commits);
  // Another screen shows, so another one has to be ready.
  scrolled(2 * 250);
  frame();
  frame();
  expect(of(kinds.commit).length).toBeGreaterThan(commits);
});

test('reports a picture that the compositor refused, and one that it cannot draw', async () => {
  const { frame, tell } = await root();
  tell(2, 3, 1);
  expect(frame).toThrow('refused a picture');
  tell(5);
  expect(frame).toThrow('cannot draw');
});

test('releases an image with the next picture that does not show it', async () => {
  const { compositor, render, frame, of } = await root();
  compositor.release(9);
  render('#00ff00');
  await vi.waitFor(
    () => {
      frame();
      expect(of(kinds.release)).toEqual([[3, 9]]);
    },
    { interval: 2 },
  );
});

test('a host with half of the functions is refused', () => {
  expect(compositorBridge({})).toBeUndefined();
  expect(() => compositorBridge({ compositorVersion: 1, compositorSend: () => undefined })).toThrow();
});
