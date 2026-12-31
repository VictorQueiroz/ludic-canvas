import { readFile } from 'node:fs/promises';
import { createRef } from 'react';
import { expect, test, vi } from 'vitest';
import {
  createHeadlessHost,
  createPortableUI,
  DrawOp,
  FontBook,
  ManualClock,
  type NodeHandle,
  RecordingRenderer,
  Text,
  View,
} from '../src/core.ts';
import type { HostNode } from '../src/runtime/nodes.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { FixedText } from './support/fixed-text.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { nth } from './support/narrow.ts';

const exit = { opacity: 0, animation: { type: 'timing', duration: 100, curve: 'linear' } } as const;
const box = { width: 50, height: 20 };
const red = '#ff0000',
  green = '#00ff00',
  blue = '#0000ff';

function rejectNext(renderer: RecordingRenderer) {
  vi.spyOn(renderer, 'submit').mockImplementationOnce(() => {
    throw Error('rejected');
  });
}

test.for([
  { change: 'reorder', next: [green, red] },
  { change: 'delete', next: [green] },
  { change: 'replace', next: [blue, green] },
])('parent exit keeps accepted nested paint order after rejected $change', async ({ next }, { onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const scene = (colors: string[]) => (
    <View exit={exit}>
      <View style={{ left: 10 }}>
        {colors.map((background) => (
          <View key={background} style={{ ...box, background }} />
        ))}
      </View>
    </View>
  );
  const shown = commands(await ui.render(scene([red, green])), DrawOp.Rect);
  expect(shown).toHaveLength(2);
  rejectNext(ui.renderer);
  await expect(ui.render(scene(next))).rejects.toThrow('rejected');
  expect(commands(await ui.render(null), DrawOp.Rect)).toEqual(shown);
  expect(commands(ui.at(50), DrawOp.Rect).map((row) => [row[1], ...row.slice(5, 9)])).toEqual([
    [10, 0.5, 0, 0, 0.5],
    [10, 0, 0.5, 0, 0.5],
  ]);
  expect(commands(ui.at(100), DrawOp.Rect)).toHaveLength(0);
});

test('restoring replaced paint never restores the removed button or its input capture', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  const press = vi.fn();
  const scene = (id: string) => (
    <View exit={exit}>
      <View key={id} ref={ref} id={id} role="button" label={id} onPress={press} style={{ ...box, background: red }} />
    </View>
  );
  const event = { pointerId: 5, pointerType: 'mouse', x: 10, y: 10, button: 0 } as const;
  await ui.render(scene('first'));
  const original = ref.current;
  expect(ui.host.semantics[0]?.id).toBe('first');
  ui.host.dispatch({ type: 'pointerdown', ...event });
  ui.at(1);
  expect(ui.host.hasPointerCapture(5)).toBe(true);
  rejectNext(ui.renderer);
  await expect(ui.render(scene('second'))).rejects.toThrow('rejected');
  expect(ref.current).not.toBe(original);
  await ui.render(null);
  expect(ref.current).toBeNull();
  expect(ui.host.hasPointerCapture(5)).toBe(false);
  expect(ui.host.semantics).toEqual([]);
  ui.host.dispatch({ type: 'pointerup', ...event });
  ui.host.dispatch({ type: 'pointerdown', ...event });
  ui.host.dispatch({ type: 'pointerup', ...event });
  expect(press).not.toHaveBeenCalled();
  expect(commands(ui.at(51), DrawOp.Rect)[0]?.[8]).toBe(0.5);
});

test.for(['exit', 'retry', 'accept', 'destroy'])(
  'native runs belong to the accepted child after replacement: %s',
  async (outcome, { onTestFinished }) => {
    const nativeText = new FixedText();
    const ui = createMotionHarness({ retainFrame: true, nativeText });
    onTestFinished(ui.destroy);
    const scene = (name: string) => (
      <View exit={exit}>
        <Text key={name} style={{ width: 120, height: 24 }}>
          {name}
        </Text>
      </View>
    );
    const current = () => [...nativeText.runs.values()].map((run) => run.text);
    const first = nth(commands(await ui.render(scene('first')), DrawOp.TextRun), 0);
    expect(nativeText.runs.get(nth(first, 1))?.text).toBe('first');
    if (outcome !== 'accept') {
      rejectNext(ui.renderer);
      await expect(ui.render(scene('rejected'))).rejects.toThrow('rejected');
    }
    if (outcome === 'destroy') {
      ui.destroy();
      expect(nativeText.runs.size).toBe(0);
      return;
    }
    if (outcome !== 'exit') {
      await ui.render(scene('next'));
      expect(current()).toEqual(['next']);
      expect(nativeText.runs.has(nth(first, 1))).toBe(false);
    }
    await ui.render(null);
    const expected = outcome === 'exit' ? 'first' : 'next';
    expect(commands(ui.at(50), DrawOp.TextRun).map((row) => [nativeText.runs.get(nth(row, 1))?.text, row[8]])).toEqual([
      [expected, 0.5],
    ]);
    expect(current()).toEqual([expected]);
    ui.at(100);
    expect(nativeText.runs.size).toBe(0);
  },
);

test.for(['unchanged', 'rejected', 'accepted'])(
  'parent exit follows the last accepted child clock: %s revival',
  async (revival, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const scene = (present: boolean) => (
      <View exit={exit}>{present && <View key="child" exit={exit} style={{ ...box, background: red }} />}</View>
    );
    const opacity = (time: number) => commands(ui.at(time), DrawOp.Rect).map((row) => row[8]);
    await ui.render(scene(true));
    await ui.render(scene(false));
    expect(opacity(25)).toEqual([0.75]);
    if (revival === 'rejected') {
      rejectNext(ui.renderer);
      await expect(ui.render(scene(true))).rejects.toThrow('rejected');
    } else if (revival === 'accepted') await ui.render(scene(true));
    await ui.render(null);
    expect(opacity(25)).toEqual([0.75]);
    // A successful revival leaves a regular child frozen at its last sample.
    // Otherwise its own exit clock keeps advancing beneath the parent's fade.
    expect(opacity(50)).toEqual([revival === 'accepted' ? 0.5625 : 0.375]);
    expect(opacity(100)).toEqual(revival === 'accepted' ? [0.1875] : []);
    expect(opacity(125)).toEqual([]);
  },
);

test.for(['replace', 'revive'])(
  'multiple rejected commits preserve the accepted grandchildren: %s',
  async (action, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const scene = (color: string) => (
      <View key="parent" exit={exit}>
        <View key="wrapper" style={{ left: 7 }}>
          <View key={color} style={{ ...box, background: color }} />
        </View>
      </View>
    );
    await ui.render(scene(red));
    if (action === 'revive') await ui.render(null);
    const accepted = commands(ui.at(25), DrawOp.Rect);
    const alpha = action === 'revive' ? 0.75 : 1;
    expect(accepted[0]?.[8]).toBe(alpha);
    for (const color of [green, blue]) {
      rejectNext(ui.renderer);
      await expect(ui.render(scene(color))).rejects.toThrow('rejected');
    }
    expect(commands(await ui.render(null), DrawOp.Rect)).toEqual(accepted);
    expect(commands(ui.at(75), DrawOp.Rect).map((row) => [row[1], ...row.slice(5, 9)])).toEqual([
      [7, alpha / 2, 0, 0, alpha / 2],
    ]);
    expect(commands(ui.at(125), DrawOp.Rect)).toHaveLength(0);
  },
);

test('a completed independent child is not restored by a later parent exit', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const scene = (show: boolean, color: string) => (
    <View exit={exit}>
      {show && <View key="short" exit={exit} style={{ ...box, background: red }} />}
      <View key={color} style={{ ...box, background: color }} />
    </View>
  );
  const colors = (time: number) => commands(ui.at(time), DrawOp.Rect).map((row) => [...row.slice(5, 9)]);
  await ui.render(scene(true, green));
  await ui.render(scene(false, green));
  expect(colors(50)).toEqual([
    [0.5, 0, 0, 0.5],
    [0, 1, 0, 1],
  ]);
  expect(colors(100)).toEqual([[0, 1, 0, 1]]);
  rejectNext(ui.renderer);
  await expect(ui.render(scene(false, blue))).rejects.toThrow('rejected');
  await ui.render(null);
  expect(colors(150)).toEqual([[0, 0.5, 0, 0.5]]);
  expect(colors(200)).toEqual([]);
});

test('Yoga keeps a rejected replacement out of layout when its parent exits and returns', async ({
  onTestFinished,
}) => {
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const clock = new ManualClock();
  const renderer = new RecordingRenderer();
  const host = createHeadlessHost({ width: 400, height: 300 }, { clock });
  const root = createPortableUI({ host, layout, renderer, fonts: new FontBook() });
  onTestFinished(() => root.destroy());
  const ref = createRef<NodeHandle>();
  const scene = (color?: string) => (
    <View>
      {color && (
        <View key="row" exit={exit}>
          <View ref={ref} key={color} style={{ ...box, height: color === red ? 20 : 40, background: color }} />
        </View>
      )}
      <View key="next" style={{ ...box, background: blue }} />
    </View>
  );
  const rows = () => {
    root.frame();
    return commands(renderer.frame, DrawOp.Rect).map((row) => [row[2], row[4], ...row.slice(5, 9)]);
  };
  root.render(scene(red));
  await vi.waitFor(() => expect(ref.current).not.toBeNull());
  expect(rows()).toEqual([
    [0, 20, 1, 0, 0, 1],
    [20, 20, 0, 0, 1, 1],
  ]);
  const previous = ref.current;
  root.render(scene(green));
  await vi.waitFor(() => expect(ref.current).not.toBe(previous));
  rejectNext(renderer);
  expect(rows).toThrow('rejected');
  root.render(scene());
  await vi.waitFor(() => expect(ref.current).toBeNull());
  expect(rows()).toEqual([
    [0, 20, 1, 0, 0, 1],
    [0, 20, 0, 0, 1, 1],
  ]);
  clock.set(50);
  expect(rows()).toEqual([
    [0, 20, 0.5, 0, 0, 0.5],
    [0, 20, 0, 0, 1, 1],
  ]);
  root.render(scene(green));
  await vi.waitFor(() => expect(ref.current).not.toBeNull());
  clock.set(75);
  rows();
  clock.set(175);
  expect(rows()).toEqual([
    [0, 40, 0, 1, 0, 1],
    [40, 20, 0, 0, 1, 1],
  ]);
});

test.for(['unarmed', 'armed', 'retire'])(
  'an interrupted child keeps the original grandchildren across a rejected revival: %s parent',
  async (mode, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const scene = (shade?: string) => (
      <View exit={mode === 'unarmed' ? undefined : exit}>
        {shade && (
          <View key="tile" exit={exit}>
            <View key={shade} style={{ ...box, background: shade }} />
          </View>
        )}
      </View>
    );
    const colors = (time: number) => commands(ui.at(time), DrawOp.Rect).map((row) => [...row.slice(5, 9)]);
    await ui.render(scene(red));
    await ui.render(scene());
    expect(colors(25)).toEqual([[0.75, 0, 0, 0.75]]);
    rejectNext(ui.renderer);
    await expect(ui.render(scene(blue))).rejects.toThrow('rejected');
    await ui.render(mode === 'retire' ? null : scene());
    expect(colors(25)).toEqual([[0.75, 0, 0, 0.75]]);
    // A surviving parent accepts a fresh removal; a departing one retains
    // the previously accepted child exit under its own opacity.
    const alpha = mode === 'retire' ? 0.375 : 0.5625;
    expect(colors(50)).toEqual([[alpha, 0, 0, alpha]]);
    expect(colors(125)).toEqual([]);
  },
);

test.for(['same', 'replace'])(
  'repeated interruption frees each Yoga child once: %s',
  async (mode, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const scene = (shade: string) => (
      <View key="tile" exit={exit}>
        <View key={shade} style={{ ...box, background: shade }} />
      </View>
    );
    await ui.render(scene(red));
    for (let pass = 0; pass < 3; pass++) {
      await ui.render(null);
      ui.advance(10);
      rejectNext(ui.renderer);
      await expect(ui.render(scene(mode === 'replace' ? blue : red))).rejects.toThrow('rejected');
      await ui.render(null);
      const rect = nth(commands(ui.advance(10), DrawOp.Rect), 0);
      expect(rect[5]).toBeCloseTo(0.81);
      expect(rect[7]).toBe(0);
      await ui.render(scene(red));
      expect(nth(commands(ui.advance(100), DrawOp.Rect), 0)[8]).toBe(1);
    }
  },
);

test('a rejected outer return can retire just the inner branch with its original content', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const scene = (shade?: string) => (
    <View key="outer" exit={exit}>
      {shade && (
        <View key="inner" exit={exit}>
          <View key={shade} style={{ ...box, background: shade }} />
        </View>
      )}
    </View>
  );
  await ui.render(scene(red));
  await ui.render(null);
  ui.at(25);
  rejectNext(ui.renderer);
  await expect(ui.render(scene(blue))).rejects.toThrow('rejected');
  const rows = commands(await ui.render(scene()), DrawOp.Rect);
  expect(rows.map((row) => [...row.slice(5, 9)])).toEqual([[0.75, 0, 0, 0.75]]);
  expect(commands(ui.at(125), DrawOp.Rect)).toHaveLength(0);
});

test('a rejected second removal cannot steal the accepted descendants from an earlier clock', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const scene = (shade?: string) => (
    <View exit={exit}>
      {shade && (
        <View key="tile" exit={exit}>
          <View key={shade} style={{ ...box, background: shade }} />
        </View>
      )}
    </View>
  );
  await ui.render(scene(red));
  await ui.render(scene());
  ui.at(25);
  for (const next of [scene(blue), scene()]) {
    rejectNext(ui.renderer);
    await expect(ui.render(next)).rejects.toThrow('rejected');
  }
  await ui.render(null);
  expect(commands(ui.at(50), DrawOp.Rect).map((row) => [...row.slice(5, 9)])).toEqual([[0.375, 0, 0, 0.375]]);
  expect(commands(ui.at(100), DrawOp.Rect)).toHaveLength(0);
});

test.for(['hidden', 'disarmed', 'visible'])(
  'a rejected revival cannot leave a detached exit active after an accepted %s update',
  async (mode, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const ref = createRef<NodeHandle>();
    const scene = (present: boolean, accept = false) => (
      <View style={accept && mode === 'hidden' ? { display: 'none' } : undefined}>
        <View exit={accept && mode === 'disarmed' ? undefined : exit}>
          {present && <View key="tile" ref={ref} exit={exit} style={{ ...box, background: red }} />}
        </View>
      </View>
    );
    await ui.render(scene(true));
    const original = ref.current as HostNode;
    await ui.render(scene(false));
    expect(commands(ui.at(25), DrawOp.Rect)[0]?.[8]).toBe(0.75);
    rejectNext(ui.renderer);
    await expect(ui.render(scene(true))).rejects.toThrow('rejected');
    expect(original.parent).toBeUndefined();
    await ui.render(scene(true, true));
    const rows = commands(ui.at(200), DrawOp.Rect);
    expect(rows.map((row) => row[8])).toEqual(mode === 'hidden' ? [] : [1]);
    expect(original.ctx.exits?.size).toBe(0);
    expect(original.destroyed).toBe(true);
  },
);

test.for(['hidden', 'disarmed', 'visible'])(
  'a rejected replacement releases previous non-exiting native content on %s acceptance',
  async (mode, { onTestFinished }) => {
    const nativeText = new FixedText();
    const ui = createMotionHarness({ retainFrame: true, nativeText });
    onTestFinished(ui.destroy);
    const scene = (name: string, accept = false) => (
      <View style={accept && mode === 'hidden' ? { display: 'none' } : undefined}>
        <View exit={accept && mode === 'disarmed' ? undefined : exit}>
          <Text key={name} style={{ width: 100, height: 20 }}>
            {name}
          </Text>
        </View>
      </View>
    );
    const first = nth(nth(commands(await ui.render(scene('first')), DrawOp.TextRun), 0), 1);
    expect(nativeText.runs.get(first)?.text).toBe('first');
    rejectNext(ui.renderer);
    await expect(ui.render(scene('next'))).rejects.toThrow('rejected');
    const shown = commands(await ui.render(scene('next', true)), DrawOp.TextRun);
    expect(shown.map((row) => nativeText.runs.get(nth(row, 1))?.text)).toEqual(mode === 'hidden' ? [] : ['next']);
    expect(nativeText.runs.has(first)).toBe(false);
    expect([...nativeText.runs.values()].some((run) => run.text === 'first')).toBe(false);
    ui.destroy();
    expect(nativeText.runs.size).toBe(0);
  },
);

test('a rejected revival parks nested clocks and a retiring ancestor reclaims their original deadlines', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const tile = createRef<NodeHandle>();
  const leaf = createRef<NodeHandle>();
  const scene = (outer: boolean, inner: boolean) => (
    <View exit={exit}>
      {outer && (
        <View key="tile" ref={tile} exit={exit}>
          {inner && <View key="leaf" ref={leaf} style={{ ...box, background: red }} exit={exit} />}
        </View>
      )}
    </View>
  );
  const alpha = (time: number) => commands(ui.at(time), DrawOp.Rect).map((row) => row[8]);
  await ui.render(scene(true, true));
  const oldTile = tile.current as HostNode;
  const oldLeaf = leaf.current as HostNode;
  const ctx = oldTile.ctx;
  await ui.render(scene(true, false));
  expect(alpha(25)).toEqual([0.75]);
  await ui.render(scene(false, false));
  expect(alpha(50)).toEqual([0.375]);
  expect(ctx.exits?.size).toBe(2);
  rejectNext(ui.renderer);
  await expect(ui.render(scene(true, true))).rejects.toThrow('rejected');
  expect(ctx.exits?.size).toBe(0);
  expect(oldTile.destroyed).toBe(false);
  expect(oldLeaf.destroyed).toBe(false);
  await ui.render(null);
  expect(ctx.exits?.has(oldTile)).toBe(true);
  expect(ctx.exits?.has(oldLeaf)).toBe(true);
  expect(alpha(75)).toEqual([0.09375]);
  expect(alpha(100)).toEqual([]);
  expect(oldLeaf.destroyed).toBe(true);
  ui.at(125);
  expect(oldTile.destroyed).toBe(true);
  ui.at(150);
  expect(ctx.exits?.size).toBe(0);
});
