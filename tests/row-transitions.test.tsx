import { restoreScrollAnchor, scrollAnchorOffset } from '../src/scroll.ts';
import { useLayoutEffect, useState } from 'react';
import { test, expect, vi } from 'vitest';
import { VirtualList, View, DrawOp, createVirtualListHandle, createScrollHandle } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';
const linear = { type: 'timing', duration: 100, curve: 'linear' } as const;
const rows = (
  items: string[],
  transition = (item: string, index: number) => ({ exit: { opacity: 0, animation: linear }, move: linear }),
  options?: { handle: ReturnType<typeof createVirtualListHandle>; overscan?: number },
) => (
  <VirtualList
    {...options}
    items={items}
    getItemKey={String}
    getItemLabel={String}
    getItemTransition={transition}
    label="Cities"
    itemHeight={20}
    style={{ width: 100, height: 80 }}
    rowStyle={{ background: '#ff6600' }}
    renderItem={() => null}
  />
);

test('keyed rows leave semantics at once, move independently and revive once', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  const labels = () => ui.host.semantics.filter((n) => n.role === 'option').map((n) => n.label);
  await ui.render(rows(['A', 'B']));
  expect(labels()).toEqual(['A', 'B']);
  await ui.render(rows(['B']));
  expect(labels()).toEqual(['B']);
  const mid = commands(ui.at(50), DrawOp.Rect);
  expect(mid).toHaveLength(2);
  expect(nth(mid, 0)[8]).toBeCloseTo(0.5);
  expect(nth(mid, 1)[2]).toBeCloseTo(10);
  const revived = commands(await ui.render(rows(['A', 'B'])), DrawOp.Rect);
  expect(labels()).toEqual(['A', 'B']);
  expect(revived).toHaveLength(2);
  expect(nth(revived, 0)[8]).toBeCloseTo(0.5);
  expect(commands(ui.at(150), DrawOp.Rect).map((r) => r[2])).toEqual([0, 20]);
});

test('only mounted rows resolve transition props', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  const transition = vi.fn((item: string, index: number) => ({
    exit: { opacity: 0, animation: linear },
    move: linear,
  }));
  await ui.render(
    rows(
      Array.from({ length: 1000 }, (_, i) => String(i)),
      transition,
    ),
  );
  expect(transition).toHaveBeenCalledWith('0', 0);
  expect(transition.mock.calls.every(([name, index]) => name === String(index) && index < 10)).toBe(true);
});

test('motion props cannot replace the identity or input policy of a focused row', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const press = vi.fn();
  // A shared configuration object can have extra fields under structural
  // typing. Only the transition fields are part of getItemTransition.
  const settings = { move: linear, exit: { opacity: 0, animation: linear }, pointerEvents: 'none' as const };
  const list = (items: (number | string)[]) => (
    <VirtualList
      items={items}
      getItemKey={(item) => item}
      getItemLabel={(item) => typeof item}
      getItemTransition={() => settings}
      itemHeight={20}
      selectedKey={1}
      label="Rows"
      style={{ width: 100, height: 80 }}
      renderItem={() => null}
      onItemPress={press}
    />
  );
  const option = (label: string) => ui.host.semantics.find((n) => n.role === 'option' && n.label === label);
  await ui.render(list([1, '1']));
  const text = present(option('string'), 'option()');
  await ui.flush(() => ui.host.activate(present(text.id, 'id')));
  expect(press).toHaveBeenCalledWith('1', 1);
  expect(ui.host.focused).toBe(text.key);
  await ui.render(list(['1']));
  ui.at(50);
  expect(option('number')).toBeUndefined();
  expect(option('string')).toMatchObject({ key: text.key, selected: false, y: 10 });
  expect(ui.host.focused).toBe(text.key);
  await ui.render(list([1, '1']));
  ui.at(150);
  expect(option('number')).toMatchObject({ selected: true, y: 0 });
  expect(option('string')).toMatchObject({ key: text.key, selected: false, y: 20 });
  expect(ui.host.focused).toBe(text.key);
});

test('a restored viewport anchor stays put while siblings move, including clamped offsets', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const handle = createVirtualListHandle();
  const list = (items: string[]) => rows(items, undefined, { handle });
  const y = (label: string) => ui.host.semantics.find((n) => n.label === label)?.y;
  await ui.render(list([...'ABCDEFGHIJKLMNO']));
  await ui.flush(() => handle.scroll.scrollTo(60));
  expect(y('D')).toBe(0);
  await ui.render(list([...'XABCDFEGHIJKLMNO']));
  expect(handle.scroll.getSnapshot().offset).toBe(80);
  expect([y('D'), y('E')]).toEqual([0, 20]);
  ui.at(50);
  expect([y('D'), y('E')]).toEqual([0, 30]);
  ui.at(100);
  await ui.flush(() => handle.scroll.scrollTo(100));
  expect(y('F')).toBe(0);
  await ui.render(list([...'YXABCDFE']));
  expect(handle.scroll.getSnapshot().offset).toBe(80);
  expect(y('F')).toBe(0);
  ui.at(150);
  expect(y('F')).toBe(20);
  ui.at(200);
  expect(y('F')).toBe(40);
});

test('virtual window evictions do not fade old rows behind new rows', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const handle = createVirtualListHandle();
  await ui.render(rows([...'ABCDEFGHIJKLMNO'], undefined, { handle, overscan: 0 }));
  await ui.flush(() => handle.scroll.scrollTo(180));
  const visible = commands(ui.at(50), DrawOp.Rect).filter((r) => r[4] === 20);
  expect(visible.map((r) => [r[2], r[8]])).toEqual([
    [0, 1],
    [20, 1],
    [40, 1],
    [60, 1],
  ]);
});

const alphabet = [...'ABCDEFGHIJKLMNO'];
const fade = { opacity: 0, animation: linear };
function fixture(
  handle: ReturnType<typeof createVirtualListHandle>,
  items: string[],
  itemHeight = 20,
  gap = 0,
  contentPadding = 0,
) {
  return (
    <VirtualList
      handle={handle}
      items={items}
      label="Rows"
      itemHeight={itemHeight}
      gap={gap}
      contentPadding={contentPadding}
      style={{ width: 100, height: 80 }}
      getItemKey={String}
      getItemLabel={String}
      rowStyle={(label) => ({ background: label === 'D' ? '#ff0000' : '#0000ff' })}
      getItemTransition={() => ({ move: linear, exit: fade })}
      renderItem={() => null}
    />
  );
}
type Harness = ReturnType<typeof createMotionHarness>;
const red = (frame: ReturnType<Harness['frame']>) =>
  commands(frame, DrawOp.Rect)
    .filter((c) => nth(c, 5) > 0 && c[6] === 0 && c[7] === 0)
    .map((c) => [c[2], c[8]]);
const position = (ui: Harness, key: string) => ui.host.semantics.find((n) => n.role === 'option' && n.label === key)?.y;
const reject = (ui: Harness) =>
  vi.spyOn(ui.renderer, 'submit').mockImplementationOnce(() => {
    throw Error('rejected');
  });

test.for([false, true])(
  'the departing anchor ignores restoration, but follows real scrolling (retry: %s)',
  async (retry, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const h = createVirtualListHandle();
    await ui.render(fixture(h, alphabet));
    await ui.flush(() => h.scroll.scrollTo(60));
    const removed = fixture(
      h,
      alphabet.filter((x) => x !== 'D'),
    );
    if (retry) {
      reject(ui);
      await expect(ui.render(removed)).rejects.toThrow('rejected');
      ui.clock.set(10);
    }
    const start = await ui.render(removed);
    expect(h.scroll.getSnapshot().offset).toBe(40);
    expect(position(ui, 'D')).toBeUndefined();
    expect(red(start)).toEqual([[0, 1]]);
    expect(red(ui.advance(25))).toEqual([[0, 0.75]]);
    expect(red(await ui.flush(() => h.scroll.scrollBy(-5)))).toEqual([[5, 0.75]]);
    expect(red(ui.advance(75))).toEqual([]);
  },
);

test('swapping controllers does not replay previous anchor compensation', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const old = createVirtualListHandle(),
    next = createVirtualListHandle();
  const items = ['X', ...alphabet];
  await ui.render(fixture(old, alphabet));
  await ui.flush(() => old.scroll.scrollTo(60));
  await ui.render(fixture(old, items));
  ui.at(100);
  expect(position(ui, 'D')).toBe(0);
  await ui.render(fixture(next, items));
  expect(old.scroll.getSnapshot().connected).toBe(false);
  expect(next.scroll.getSnapshot().offset).toBe(80);
  expect(position(ui, 'D')).toBe(0);
  ui.advance(50);
  expect(position(ui, 'D')).toBe(0);
});

test('height, gap and padding changes retarget around the surviving viewport row', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const h = createVirtualListHandle();
  await ui.render(fixture(h, alphabet));
  await ui.flush(() => h.scroll.scrollTo(60));
  await ui.render(fixture(h, alphabet, 24, 4, 6));
  expect(h.scroll.getSnapshot().offset).toBe(90);
  expect([position(ui, 'D'), position(ui, 'E')]).toEqual([0, 20]);
  ui.at(50);
  expect([position(ui, 'D'), position(ui, 'E')]).toEqual([0, 24]);
  await ui.render(fixture(h, alphabet, 14, 2, 2));
  expect(h.scroll.getSnapshot().offset).toBe(50);
  expect([position(ui, 'D'), position(ui, 'E')]).toEqual([0, 24]);
  ui.at(100);
  expect([position(ui, 'D'), position(ui, 'E')]).toEqual([0, 20]);
  ui.at(150);
  expect([position(ui, 'D'), position(ui, 'E')]).toEqual([0, 16]);
});

test('a rejected reorder cannot advance row placement or leave an exit behind on revival', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const h = createVirtualListHandle();
  await ui.render(fixture(h, alphabet));
  await ui.flush(() => h.scroll.scrollTo(60));
  reject(ui);
  await expect(ui.render(fixture(h, [...'XABCDFEGHIJKLMNO']))).rejects.toThrow('rejected');
  ui.at(20);
  expect([position(ui, 'D'), position(ui, 'E')]).toEqual([0, 20]);
  ui.at(70);
  expect([position(ui, 'D'), position(ui, 'E')]).toEqual([0, 30]);
  reject(ui);
  await expect(ui.render(fixture(h, [...'XABCEFGHIJKLMNO']))).rejects.toThrow('rejected');
  const restored = await ui.render(fixture(h, [...'XABCDFEGHIJKLMNO']));
  expect(red(restored)).toEqual([[0, 1]]);
  expect(ui.host.semantics.filter((n) => n.label === 'D')).toHaveLength(1);
});

test('evicting and reusing a key does not revive a previous data removal off window', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const h = createVirtualListHandle();
  await ui.render(fixture(h, alphabet));
  const key = present(
    ui.host.semantics.find((n) => n.label === 'D'),
    'semantics match',
  ).key;
  await ui.render(
    fixture(
      h,
      alphabet.filter((x) => x !== 'D'),
    ),
  );
  expect(red(ui.at(25))).toEqual([[60, 0.75]]);
  const next = [...alphabet.filter((x) => x !== 'D'), 'D'];
  expect(red(await ui.render(fixture(h, next)))).toEqual([]);
  await ui.flush(() => h.scroll.scrollTo(220));
  expect(ui.host.semantics.find((n) => n.label === 'D')?.key).not.toBe(key);
  expect(red(ui.at(50))).toEqual([[60, 1]]);
});

test.for([false, true])(
  'multiple commits compose pending anchor adjustments without overriding an explicit command (%s)',
  async (command, { onTestFinished }) => {
    const ui = createMotionHarness({ retainFrame: true });
    onTestFinished(ui.destroy);
    const h = createVirtualListHandle();
    function Scene({ prepend }: { prepend: boolean }) {
      const [second, setSecond] = useState(false);
      useLayoutEffect(() => {
        if (prepend) {
          if (command) h.scroll.scrollTo(20);
          setSecond(true);
        }
      }, [prepend]);
      const items = second ? ['Y', 'X', ...alphabet] : prepend ? ['X', ...alphabet] : alphabet;
      return fixture(h, items);
    }
    await ui.render(<Scene prepend={false} />);
    await ui.flush(() => h.scroll.scrollTo(60));
    await ui.render(<Scene prepend />);
    expect(h.scroll.getSnapshot().offset).toBe(command ? 20 : 100);
    ui.at(100);
    expect(position(ui, 'D')).toBe(command ? 80 : 0);
  },
);

test('an entry applies only to a new key, and virtual eviction does not leave live host controls', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const h = createVirtualListHandle();
  const scene = (items: string[]) => (
    <VirtualList
      handle={h}
      items={items}
      label="Rows"
      keyLookup="lazy"
      overscan={0}
      itemHeight={20}
      style={{ width: 100, height: 80 }}
      getItemKey={String}
      getItemLabel={String}
      rowStyle={{ background: '#ff0000' }}
      getItemTransition={() => ({ enter: fade, exit: fade })}
      renderItem={() => null}
    />
  );
  await ui.render(scene(alphabet));
  expect(red(ui.at(50))).toEqual([
    [0, 0.5],
    [20, 0.5],
    [40, 0.5],
    [60, 0.5],
  ]);
  ui.at(100);
  const replaced = [...alphabet];
  replaced[2] = 'new';
  await ui.render(scene(replaced));
  const mid = red(ui.at(150));
  expect(mid.filter(([y]) => y === 40)).toEqual([
    [40, 0.5],
    [40, 0.5],
  ]);
  expect(mid.filter(([y]) => y !== 40)).toEqual([
    [0, 1],
    [20, 1],
    [60, 1],
  ]);
  expect(position(ui, 'C')).toBeUndefined();
  expect(position(ui, 'new')).toBe(40);
  await ui.flush(() => h.scroll.scrollTo(140));
  expect(position(ui, 'new')).toBeUndefined();
  ui.at(300);
  expect(red(ui.frame())).toEqual([
    [0, 1],
    [20, 1],
    [40, 1],
    [60, 1],
  ]);
});

test('foreign scroll handles are rejected before receiving an anchor command', () => {
  const handle = { ...createScrollHandle(), scrollTo: vi.fn() };
  expect(() => restoreScrollAnchor(handle, 15)).toThrow('createScrollHandle');
  expect(() => scrollAnchorOffset(handle)).toThrow('createScrollHandle');
  expect(handle.scrollTo).not.toHaveBeenCalled();
});

test('option semantics alone never trigger row layout compensation', async ({ onTestFinished }) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const h = createScrollHandle();
  await ui.render(
    <View scrollHandle={h} style={{ width: 100, height: 80, overflow: 'scroll' }}>
      <View style={{ height: 300 }}>
        <View
          focusable
          role="option"
          label="Other"
          move={linear}
          style={{ top: 40, width: 100, height: 20, background: '#ff0000' }}
        />
      </View>
    </View>,
  );
  expect(position(ui, 'Other')).toBe(40);
  await ui.flush(() => restoreScrollAnchor(h, 20));
  expect(position(ui, 'Other')).toBe(20);
  expect(position(ui, 'Other')).toBe(red(ui.advance(50))[0]?.[0]);
});

test('a relative command following a pending anchor still scrolls immediately', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const h = createVirtualListHandle();
  function Scene({ prepend }: { prepend: boolean }) {
    useLayoutEffect(() => {
      if (prepend) h.scroll.scrollBy(5);
    }, [prepend]);
    return fixture(h, prepend ? ['X', ...alphabet] : alphabet);
  }
  await ui.render(<Scene prepend={false} />);
  await ui.flush(() => h.scroll.scrollTo(60));
  await ui.render(<Scene prepend />);
  expect(h.scroll.getSnapshot().offset).toBe(85);
  expect(position(ui, 'D')).toBe(-5);
  expect(position(ui, 'E')).toBe(15);
  ui.at(100);
  expect(position(ui, 'E')).toBe(15);
});

test('recycling a long lazy list releases every evicted layout by the next accepted frame', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness({ retainFrame: true });
  onTestFinished(ui.destroy);
  const created = vi.spyOn(ui.layout, 'create'),
    freed = vi.spyOn(ui.layout, 'free');
  const h = createVirtualListHandle();
  await ui.render(
    <VirtualList
      items={Array.from({ length: 500 }, (_, i) => i)}
      getItemKey={(n: number) => n}
      getItemLabel={String}
      getItemTransition={() => ({ exit: fade, move: linear })}
      renderItem={() => null}
      handle={h}
      keyLookup="lazy"
      label="Rows"
      overscan={0}
      itemHeight={20}
      style={{ width: 100, height: 80 }}
    />,
  );
  for (const index of [50, 120, 250, 400, 260, 100, 20]) {
    await ui.flush(() => h.scroll.scrollTo(index * 20));
    // Spacer, viewport, active row and the four visible rows.
    expect(created.mock.calls.length - freed.mock.calls.length).toBe(7);
    expect(position(ui, String(index))).toBe(0);
  }
  await ui.render(null);
  expect(h.scroll.getSnapshot().connected).toBe(false);
  expect(freed.mock.calls.length).toBe(created.mock.calls.length);
});
