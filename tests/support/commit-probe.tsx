import { StrictMode, useLayoutEffect, useState } from 'react';
import { FontBook } from '../../src/gfx/font.ts';
import { Text, View } from '../../src/primitives.ts';
import { createUiRoot } from '../../src/runtime/reconciler.ts';
import { CommitBridge } from '../../src/runtime/engine/commits.ts';
import { Batch, Kind, Record, Style } from '../../src/runtime/engine/wire.ts';
import { HostNode } from '../../src/runtime/nodes.ts';
import { FixedLayout } from './fixed-layout.ts';
import { openEngine } from '../../native/engine/adapter.ts';

export function probe(module?: WebAssembly.Module) {
  const errors: unknown[] = [];
  function setup() {
    const engine = module && openEngine(module, 1, 12);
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
      engine,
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
  const reads: { bytes: number; labels: string[]; width?: number }[] = [];
  const snapshot = () => {
    const list = a.root.root.children[0] as HostNode;
    const children = list.children as HostNode[];
    snapshots.push(children.map((n) => n.text));
    if (!a.engine) return;
    const result = a.engine.fields([{ id: list.id, key: Style.width }, ...children.map((n) => ({ id: n.id, key: 0 }))]);
    const view = new DataView(result.buffer);
    const labels: string[] = [];
    let width: number | undefined;
    for (let i = Batch.size; i < result.length; i += Record.bytes(view, i)) {
      if (Record.kind(view, i) === Kind.Text) {
        let label = '';
        for (let j = i + Record.size; j < i + Record.bytes(view, i); j += 2)
          label += String.fromCharCode(view.getUint16(j, true));
        labels.push(label);
      } else width = view.getFloat64(i + Record.size, true);
    }
    reads.push({ bytes: result.length, labels, width });
  };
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
  return { snapshots, reads, calls: a.calls, sibling: b.calls.length, insert: Kind.Insert };
}
