import { createRef, useState } from 'react';
import { expect, test } from 'vitest';
import {
  animate,
  createTimeline,
  DrawOp,
  FontBook,
  type NodeHandle,
  RecordingRenderer,
  RetainedLayerDecoder,
  Text,
  TextBatch,
  TextBatchHandle,
  View,
  withAnimation,
} from '../src/core.ts';
import { HostNode } from '../src/runtime/nodes.ts';
import { FixedLayout } from './support/fixed-layout.ts';
import { FixedText } from './support/fixed-text.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { nth } from './support/narrow.ts';
import { present } from '../src/present.ts';

test('a native label renders without an atlas, including the accessible name of its button', async ({
  onTestFinished,
}) => {
  const nativeText = new FixedText();
  const ui = createMotionHarness({ nativeText, retainFrame: true });
  onTestFinished(ui.destroy);
  const button = (title: string) => (
    <View role="button" onPress={() => {}} style={{ width: 80, height: 20 }}>
      <Text reusePaint style={{ fontSize: 10, color: '#ff0000' }}>
        {title}
      </Text>
    </View>
  );
  expect(ui.fonts.all()).toHaveLength(0);
  const frame = await ui.render(button('Open'));
  expect(commands(frame, DrawOp.Glyph)).toHaveLength(0);
  const run = nth(nth(commands(frame, DrawOp.TextRun), 0), 1);
  expect(nativeText.runs.get(run)?.text).toBe('Open');
  expect(ui.host.semantics.find((node) => node.role === 'button')?.label).toBe('Open');
  expect(ui.advance(1)).toBe(frame);
  const renamed = await ui.render(button('Edit'));
  expect(ui.host.semantics.find((node) => node.role === 'button')?.label).toBe('Edit');
  expect(nativeText.runs.has(run)).toBe(false);
  expect(nativeText.runs.get(nth(nth(commands(renamed, DrawOp.TextRun), 0), 1))?.text).toBe('Edit');
  ui.destroy();
  expect(nativeText.runs.size).toBe(0);
});

test('probing layout at a different width does not release the last painted run', () => {
  const nativeText = new FixedText();
  const layout = new FixedLayout();
  const node = new HostNode(
    'text',
    { children: 'label' },
    { nativeText, layout, fonts: new FontBook(), textScale: 1, invalidate() {} },
  );
  const measured = present(node.nativeShape(100, 0), 'nativeShape()');
  expect(node.nativeShape(100, 1)).toBe(measured);
  node.nativeShape(200, 0);
  expect(nativeText.runs.has(measured.id)).toBe(true);
  expect(node.nativeShape(100, 1)).toBe(measured);
  node.destroy();
  expect(nativeText.runs.size).toBe(0);
  layout.dispose();
});

test('a native selection follows timeline placement and transaction color without reshaping', async ({
  onTestFinished,
}) => {
  const nativeText = new FixedText();
  const ui = createMotionHarness({ nativeText, retainFrame: true, scale: 2 });
  onTestFinished(ui.destroy);
  const target = createRef<NodeHandle>();
  let update!: (v: boolean) => void;
  function Label() {
    const [next, set] = useState(false);
    update = set;
    return (
      <Text
        ref={target}
        reusePaint
        style={{ fontSize: 10, color: next ? '#0000ff' : '#ff0000' }}
        nativeSelection={{ start: 1, end: next ? 1 : 3, color: '#00ff00', caretColor: '#ffffff' }}
      >
        abcd
      </Text>
    );
  }
  const initial = await ui.render(<Label />);
  const runId = nth(nth(commands(initial, DrawOp.TextRun), 0), 1);
  expect([...nth(commands(initial, DrawOp.Rect), 0).slice(1, 5)]).toEqual([12, 0, 24, 20]);
  const linear = { type: 'timing', duration: 100, curve: 'linear' } as const;
  const move = createTimeline(animate(target, { translateX: [0, 20] }, linear));
  await ui.flush(() => {
    move.play();
    withAnimation(linear, () => update(true));
  });
  const mid = ui.advance(50);
  expect([...nth(commands(mid, DrawOp.TextRun), 0).slice(1, 9)]).toEqual([runId, 20, 0, 2, 0.5, 0, 0.5, 1]);
  expect([...nth(commands(mid, DrawOp.Rect), 0).slice(1, 9)]).toEqual([32, 0, 2, 20, 1, 1, 1, 1]);
  expect(nativeText.runs.size).toBe(1);
  await ui.render(null);
  expect(await move.finished).toBe(false);
  expect(nativeText.runs.size).toBe(0);
});

test('a retained native batch wakes for changed rows and releases removed runs', async ({ onTestFinished }) => {
  const nativeText = new FixedText();
  const ui = createMotionHarness({ nativeText, retainFrame: true });
  onTestFinished(ui.destroy);
  const handle = new TextBatchHandle();
  const row = { text: 'row', x: 0, y: 0, height: 20, color: '#ffffff' };
  handle.set({ rects: [], texts: [row, { ...row, y: 20 }] });
  const frame = await ui.render(<TextBatch batch={handle} style={{ width: 90, height: 50 }} />);
  expect(commands(frame, DrawOp.TextRun)).toHaveLength(2);
  expect(nativeText.runs.size).toBe(1);
  expect(ui.advance(1)).toBe(frame);
  handle.set({ rects: [], texts: [] });
  expect(commands(ui.advance(1), DrawOp.TextRun)).toHaveLength(0);
  expect(nativeText.runs.size).toBe(0);
});

test('a text run cannot silently alias a different host ID or send an invalid scale', () => {
  const r = new RecordingRenderer();
  const decoder = new RetainedLayerDecoder();
  const white = [1, 1, 1, 1] as const;
  r.begin(80, 20, 0);
  for (const id of [0, -1, 1.5, 0x1000001]) expect(() => r.textRun(id, 0, 0, 1, white, white)).toThrow();
  for (const scale of [0, -1, Infinity, 1e-100]) expect(() => r.textRun(1, 0, 0, scale, white, white)).toThrow();
  r.textRun(1, 0, 0, 1, white, white);
  r.end();
  for (const [field, value] of [
    [1, 0],
    [1, 0x1000000],
    [4, 0],
  ] as const) {
    const commands = r.frame.commands.slice();
    commands[field] = value;
    expect(() => decoder.decode({ ...r.frame, commands })).toThrow();
  }
  r.dispose();
});

test('a retiring batch releases its handle but keeps its last painted runs until the fade ends', async ({
  onTestFinished,
}) => {
  const nativeText = new FixedText();
  const ui = createMotionHarness({ nativeText, retainFrame: true });
  onTestFinished(ui.destroy);
  const handle = new TextBatchHandle();
  const set = (text: string) => handle.set({ rects: [], texts: [{ text, x: 0, y: 0, height: 20, color: '#ffffff' }] });
  const scene = (key: string) => (
    <View key={key} exit={{ opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } }}>
      <TextBatch batch={handle} style={{ width: 90, height: 50 }} />
    </View>
  );
  set('old');
  const first = nth(commands(await ui.render(scene('a')), DrawOp.TextRun), 0);
  nth(handle.content.texts, 0).text = 'mutated';
  set('new');
  await ui.render(scene('b'));
  const runs = (time: number) =>
    commands(ui.at(time), DrawOp.TextRun).map((r) => [nativeText.runs.get(nth(r, 1))?.text, r[8]]);
  expect(runs(50)).toEqual([
    ['old', 0.5],
    ['new', 1],
  ]);
  set('updated');
  expect(runs(75)).toEqual([
    ['old', 0.25],
    ['updated', 1],
  ]);
  expect(nativeText.runs.has(nth(first, 1))).toBe(true);
  expect(runs(100)).toEqual([['updated', 1]]);
  expect(nativeText.runs.has(nth(first, 1))).toBe(false);
  ui.destroy();
  expect(nativeText.runs.size).toBe(0);
});
