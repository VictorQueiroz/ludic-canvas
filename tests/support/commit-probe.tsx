import { StrictMode, useLayoutEffect, useState } from 'react';
import { FontBook } from '../../src/gfx/font.ts';
import { Text, View } from '../../src/primitives.ts';
import { createUiRoot } from '../../src/runtime/reconciler.ts';
import { CommitBridge } from '../../src/runtime/engine/commits.ts';
import { Batch, Kind, Record } from '../../src/runtime/engine/wire.ts';
import { HostNode } from '../../src/runtime/nodes.ts';
import { FixedLayout } from './fixed-layout.ts';
import { openEngine } from '../../native/engine/adapter.ts';

export function probe(module?: WebAssembly.Module) {
  const errors: unknown[] = [];
  function setup() {
    const engine = module && openEngine(module, 1, 4);
    if (module && !engine) throw new Error('No engine');
    const calls: { bytes: number; ops: number[]; ids: number[] }[] = [];
    const commits = new CommitBridge((bytes) => {
      engine?.commit(bytes);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      const ops: number[] = [],
        ids: number[] = [];
      for (let i = Batch.size; i < bytes.length; i += Record.bytes(view, i)) {
        ops.push(Record.kind(view, i));
        ids.push(Record.id(view, i));
      }
      calls.push({ bytes: bytes.length, ops, ids });
    });
    const root = createUiRoot({
      layout: new FixedLayout(),
      fonts: new FontBook(),
      textScale: 1,
      invalidate() {},
      onError: (e) => errors.push(e),
      commits,
    });
    return {
      root,
      calls,
      dispose() {
        root.destroy();
        engine?.dispose();
      },
    };
  }
  const a = setup(),
    b = setup();
  let update!: (n: number) => void;
  function List() {
    const [step, set] = useState(0);
    useLayoutEffect(() => {
      update = set;
    }, []);
    return (
      <View style={step === 2 ? {} : { width: 10 }} onPress={() => {}}>
        {(step === 0 ? ['a', 'b'] : ['b', 'a']).map((key) => (
          <Text key={key}>{key + step}</Text>
        ))}
      </View>
    );
  }
  const snapshots: string[][] = [];
  const snapshot = () => snapshots.push((a.root.root.children[0] as HostNode).children.map((n) => n.text));
  try {
    a.root.flushSync(() =>
      a.root.render(
        <StrictMode>
          <List />
        </StrictMode>,
      ),
    );
    snapshot();
    for (const step of [1, 2]) {
      a.root.flushSync(() => update(step));
      snapshot();
    }
  } finally {
    a.dispose();
    b.dispose();
  }
  if (errors.length) throw errors[0];
  return { snapshots, calls: a.calls, sibling: b.calls.length, insert: Kind.Insert };
}
