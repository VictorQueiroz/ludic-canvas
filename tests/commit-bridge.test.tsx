import { StrictMode, Suspense, useLayoutEffect, useState } from 'react';
import { expect, it } from 'vitest';
import { FontBook } from '../src/gfx/font.ts';
import { Text, View } from '../src/primitives.ts';
import { createUiRoot } from '../src/runtime/reconciler.ts';
import { CommitBridge } from '../src/runtime/engine/commits.ts';
import { Batch, Kind, Record } from '../src/runtime/engine/wire.ts';
import { FixedLayout } from './support/fixed-layout.ts';
import { probe } from './support/commit-probe.tsx';
import { exactly, nth } from './support/narrow.ts';

it('retains keys and publishes exactly one delta per affected commit', () => {
  const { calls, snapshots, sibling } = probe();
  expect(sibling).toBe(0);
  expect(snapshots).toEqual([
    ['a0', 'b0'],
    ['b1', 'a1'],
    ['b2', 'a2'],
  ]);
  const [initial, reordered, cleared, unmount] = exactly(calls, 4);
  expect(initial.ops.filter((op) => op === Kind.Create)).toHaveLength(3);
  expect(reordered.ops).toEqual([Kind.Text, Kind.Text, Kind.Insert]);
  expect(reordered.ids.slice(0, 2)).toEqual(initial.ids.filter((_, i) => initial.ops[i] === Kind.Text).reverse());
  expect(cleared.ops).toEqual([Kind.Update, Kind.Text, Kind.Text]);
  expect(unmount.ops).toEqual([Kind.Remove]);
});

it('ignores abandoned descendants and separates nested layout-effect commits', () => {
  const batches: number[][] = [];
  const commits = new CommitBridge((bytes) => {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const kinds: number[] = [];
    for (let i = Batch.size; i < bytes.length; i += Record.bytes(v, i)) kinds.push(Record.kind(v, i));
    batches.push(kinds);
  });
  const root = createUiRoot({
    layout: new FixedLayout(),
    fonts: new FontBook(),
    textScale: 1,
    invalidate() {},
    commits,
  });
  function Wait(): never {
    throw new Promise<void>(() => {});
  }
  function Fallback() {
    const [label, set] = useState('one');
    useLayoutEffect(() => set('two'), []);
    return <Text>{label}</Text>;
  }
  try {
    root.flushSync(() =>
      root.render(
        <StrictMode>
          <Suspense fallback={<Fallback />}>
            <View />
            <Wait />
          </Suspense>
        </StrictMode>,
      ),
    );
    expect(batches).toEqual([[Kind.Create, Kind.Text, Kind.Insert], [Kind.Text]]);
  } finally {
    root.destroy();
  }
});

it('isolates a rejected mirror from the committed TypeScript tree', () => {
  const failures: unknown[] = [];
  const commits = new CommitBridge(() => {
    throw new Error('rejected');
  });
  const root = createUiRoot({
    layout: new FixedLayout(),
    fonts: new FontBook(),
    textScale: 1,
    invalidate() {},
    commits,
    onError: (e) => failures.push(e),
  });
  try {
    for (const label of ['first', 'second']) root.flushSync(() => root.render(<Text>{label}</Text>));
    expect(nth(root.root.children, 0).text).toBe('second');
    expect(failures).toHaveLength(1);
  } finally {
    root.destroy();
  }
});
