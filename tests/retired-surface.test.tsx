import { createRef } from 'react';
import { expect, test, vi } from 'vitest';
import {
  animate,
  createTimeline,
  createPortableUI,
  createHeadlessHost,
  DrawOp,
  FontBook,
  ManualClock,
  RecordingRenderer,
  type NodeHandle,
  Line,
  RectBatch,
  Text,
  TextBatch,
  TextBatchHandle,
  View,
} from '../src/core.ts';
import type { HostNode } from '../src/runtime/nodes.ts';
import { FixedLayout } from './support/fixed-layout.ts';
import { FixedText } from './support/fixed-text.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';

const timing = { type: 'timing', curve: 'linear', duration: 100 } as const;
const exit = { opacity: 0, animation: timing };
const box = { width: 50, height: 20, background: '#ff0000' };
function rejectNext(renderer: RecordingRenderer) {
  vi.spyOn(renderer, 'submit').mockImplementationOnce(() => {
    throw Error('rejected');
  });
}

test('destroy drops retained branches and their parent links without waiting for another frame', async () => {
  const ui = createMotionHarness({ retainFrame: true });
  const ref = createRef<NodeHandle>();
  await ui.render(
    <View ref={ref} style={box} exit={exit}>
      <View style={box} />
    </View>,
  );
  const node = ref.current as HostNode;
  const root = present(node.parent, 'parent');
  await ui.render(null);
  ui.at(30);
  ui.destroy();
  expect(node.destroyed).toBe(true);
  expect(node.ctx.exits?.size).toBe(0);
  expect(node.children).toHaveLength(0);
  expect(root.children).toHaveLength(0);
  expect(node.parent).toBeUndefined();
});

test('a rejected surface does not replace a running transition or settle its color in the outgoing pose', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const tile = (x: number) => (
    <View style={{ ...box, translateX: x, background: x ? '#0000ff' : '#ff0000' }} exit={exit} transition={timing} />
  );
  await ui.render(tile(0));
  await ui.render(tile(100));
  const shown = nth(commands(ui.at(25), DrawOp.Rect), 0);
  expect(shown[1]).toBe(25);
  expect([...shown.slice(5, 9)]).toEqual([0.75, 0, 0.25, 1]);
  rejectNext(ui.renderer);
  expect(() => ui.at(110)).toThrow('rejected');
  expect(commands(await ui.render(null), DrawOp.Rect)[0]).toEqual(shown);
});

test('a rejected first sample does not create an exit, nor start an unseen exit clock', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const scene = <View style={box} exit={exit} />;
  rejectNext(ui.renderer);
  await expect(ui.render(scene)).rejects.toThrow('rejected');
  expect(commands(await ui.render(null), DrawOp.Rect)).toHaveLength(0);
  await ui.render(scene);
  rejectNext(ui.renderer);
  await expect(ui.render(null)).rejects.toThrow('rejected');
  expect(nth(commands(ui.at(50), DrawOp.Rect), 0)[8]).toBe(1);
  expect(nth(commands(ui.at(100), DrawOp.Rect), 0)[8]).toBe(0.5);
});

test('rejected changes to borrowed rects, line endpoints and text batch rows retain the accepted buffers', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ nativeText: new FixedText(), retainFrame: true });
  onTestFinished(ui.destroy);
  const x = [5],
    from: [number, number] = [1, 2];
  const batch = new TextBatchHandle();
  const row = { x: 6, y: 7, width: 8, height: 9, color: '#ff0000' };
  batch.set({ texts: [], rects: [row] });
  const scene = (armed: boolean) => (
    <View exit={armed ? exit : undefined}>
      <RectBatch
        style={{ width: 100, height: 100 }}
        x={x}
        y={[3]}
        width={[4]}
        height={[4]}
        colorIndex={[0]}
        palette={['#ff0000']}
      />
      <Line from={from} to={[16, 18]} color="#ffffff" />
      <TextBatch style={{ width: 120, height: 30 }} batch={batch} />
    </View>
  );
  await ui.render(scene(false));
  await ui.render(scene(true));
  x[0] = 10;
  const shown = ui.at(10);
  expect(commands(shown, DrawOp.Rect).map((row) => row[1])).toEqual([10, 6]);
  x[0] = 60;
  from[0] = 20;
  row.x = 70;
  batch.set({ texts: [], rects: [row] });
  rejectNext(ui.renderer);
  expect(() => ui.at(20)).toThrow('rejected');
  const out = await ui.render(null);
  expect(commands(out, DrawOp.Rect)).toEqual(commands(shown, DrawOp.Rect));
  expect(commands(out, DrawOp.Line)).toEqual(commands(shown, DrawOp.Line));
});

test('a keyed return removed before paint keeps its last accepted size, color, and opacity', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  const panel = (size: number) => (
    <View
      key="A"
      ref={ref}
      style={{ ...box, width: size, background: size === 50 ? '#ff0000' : '#0000ff' }}
      exit={exit}
    />
  );
  await ui.render(panel(50));
  await ui.render(null);
  const accepted = nth(commands(ui.at(50), DrawOp.Rect), 0);
  expect(accepted[8]).toBe(0.5);
  ui.root.render(panel(80));
  await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
  ui.root.render(null);
  await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
  expect(commands(ui.at(50), DrawOp.Rect)).toEqual([accepted]);
});

test.for([false, true])(
  'hosted withdrawal respects independent channels and later ownership (newer cancels first: %s)',
  async (newerFirst, { onTestFinished }) => {
    const clock = new ManualClock();
    const host = createHeadlessHost({ width: 300, height: 200, scale: 1 }, { clock });
    host.presentedTransforms = () => undefined;
    const renderer = new RecordingRenderer({ version: 2, timelines: true });
    const root = createPortableUI({ host, renderer, layout: new FixedLayout(), fonts: new FontBook() });
    onTestFinished(() => root.destroy());
    const ref = createRef<NodeHandle>();
    root.render(<View ref={ref} style={box} exit={exit} />);
    await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
    root.frame();
    const a = createTimeline(animate(ref, { translateX: [0, 100], translateY: [0, 10] }, timing));
    const b = createTimeline(animate(ref, { translateY: [0, 100] }, timing));
    a.play();
    b.play();
    root.frame();
    clock.set(25);
    (newerFirst ? b : a).cancel();
    // A never-submitted replacement cannot withdraw the existing x channel.
    const pending = createTimeline(animate(ref, { translateX: [50, 150] }, timing));
    pending.play();
    pending.cancel();
    clock.set(50);
    root.render(null);
    await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
    root.frame();
    expect([...nth(commands(renderer.frame, DrawOp.Rect), 0).slice(1, 3)]).toEqual(newerFirst ? [50, 25] : [25, 50]);
  },
);

test('rejected changes cannot replace the accepted native selection with a caret', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ nativeText: new FixedText() });
  onTestFinished(ui.destroy);
  const line = (end: number) => (
    <View exit={exit}>
      <Text
        style={{ fontSize: 10, width: 100, height: 20 }}
        nativeSelection={{ start: 1, end, color: '#ff0000', caretColor: '#0000ff' }}
      >
        word
      </Text>
    </View>
  );
  const accepted = commands(await ui.render(line(3)), DrawOp.Rect);
  expect(accepted).toHaveLength(1);
  rejectNext(ui.renderer);
  await expect(ui.render(line(1))).rejects.toThrow('rejected');
  expect(commands(await ui.render(null), DrawOp.Rect)).toEqual(accepted);
});
