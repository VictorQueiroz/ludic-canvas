import { useEffect } from 'react';
import {
  createHeadlessHost,
  createPortableUI,
  createVirtualListHandle,
  VirtualList,
  RecordingRenderer,
  FontBook,
} from '../../src/core.ts';
import { YogaLayout } from '../../src/wasm/layout.ts';
import { CommitBridge } from '../../src/runtime/engine/commits.ts';
import { commitMirror } from '../../src/runtime/engine/mirror.ts';
import { openEngine } from '../../native/engine/adapter.ts';
import { HostNode } from '../../src/runtime/nodes.ts';
import { Geometry, Box, Record, Batch, Prop, Value } from '../../src/runtime/engine/wire.ts';
import { present } from '../../src/present.ts';

export async function windowProbe(yoga: Uint8Array, module?: WebAssembly.Module) {
  const layout = await YogaLayout.load(yoga);
  const engine = module && openEngine(module, 1, 44);
  if (module && !engine) throw new Error('Missing geometry');
  const batches: number[] = [];
  const errors: unknown[] = [];
  const host = createHeadlessHost({ width: 200, height: 100 });
  let settled: HostNode;
  class ObservedBridge extends CommitBridge {
    override commit(root: HostNode) {
      settled = root;
      super.commit(root);
    }
  }
  const commits = new ObservedBridge((bytes) => {
    engine?.commit(bytes);
    batches.push(bytes.length);
  });
  const ui = createPortableUI({
    host,
    layout: Object.assign(layout, { [commitMirror]: commits }),
    fonts: new FontBook(),
    renderer: new RecordingRenderer(),
    profile: true,
    onError: (error) => errors.push(error),
  });
  const handle = createVirtualListHandle();
  function List({ items, ready }: { items: readonly number[]; ready: () => void }) {
    useEffect(ready, [ready]);
    return (
      <VirtualList
        label="Rows"
        items={items}
        handle={handle}
        itemHeight={20}
        retainWindow
        getItemKey={(n) => n}
        getItemLabel={(n) => 'item ' + n}
        renderItem={() => null}
        style={{ width: 200, height: 100 }}
      />
    );
  }
  const show = (items: readonly number[]) =>
    new Promise<void>((resolve) => ui.render(<List items={items} ready={resolve} />));
  const trace: { offset: number; focus?: string; visible: string[]; passes: number; rows?: number }[] = [];
  const parents = new Map<number, number>();
  function checkMirror(boxes: DataView) {
    for (let at = Geometry.size; at < boxes.byteLength; at += Box.size) {
      const id = Box.id(boxes, at);
      if (Box.removed(boxes, at)) parents.delete(id);
      else parents.set(id, Box.parent(boxes, at));
    }
    let count = 0;
    const labels = new Map<number, string>();
    function visit(node: HostNode, parent: number) {
      for (const child of node.children) {
        if (!(child instanceof HostNode) || child.retained || child.exiting) continue;
        if (parents.get(child.id) !== parent) throw new Error('Wrong mirrored parent or missing node: ' + child.id);
        count++;
        if (typeof child.props.label === 'string') labels.set(child.id, child.props.label);
        visit(child, child.id);
      }
    }
    visit(settled, 0);
    if (parents.get(0) !== 0 || count + 1 !== parents.size) throw new Error('Stale mirrored nodes');
    if (!labels.size) throw new Error('Expected list semantics');
    const bytes = present(engine, 'engine').fields(Array.from(labels.keys(), (id) => ({ id, key: Prop.label })));
    const view = new DataView(bytes.buffer);
    for (let at = Batch.size; at < bytes.length; at += Record.bytes(view, at)) {
      const id = Record.id(view, at);
      let label = '';
      for (let j = at + Record.size; j < at + Record.bytes(view, at); j += 2)
        label += String.fromCharCode(view.getUint16(j, true));
      if (Record.value(view, at) !== Value.String || labels.get(id) !== label)
        throw new Error('Stale mirrored label: ' + id);
      labels.delete(id);
    }
    if (labels.size) throw new Error('Missing labels');
  }
  function record() {
    const passes = present(ui.frame().profile, 'profile').layoutPasses;
    const boxes = engine?.geometry(200, 100, 1);
    if (boxes) checkMirror(boxes);
    const rows = boxes && Geometry.count(boxes, 0);
    const focus = host.semantics.find((n) => n.key === host.focused)?.label;
    const visible = host.semantics
      .filter((n) => n.label.startsWith('item ') && !n.hidden && n.y >= 0 && n.y < 100)
      .map((n) => n.label);
    trace.push({ offset: handle.scroll.getSnapshot().offset, focus, visible, passes, rows });
  }
  const data = Array.from({ length: 2000 }, (_, i) => i);
  try {
    await show(data);
    record();
    const pending = handle.focusKey(1500);
    record();
    if (!(await pending)) throw new Error('Reveal failed');
    await show([-1, ...data]);
    record();
    const unsubscribe = handle.scroll.subscribe(() => {
      if (handle.scroll.getSnapshot().offset === 200) handle.scroll.scrollTo(400);
    });
    handle.scroll.scrollTo(200);
    record();
    unsubscribe();
    await show([1500, 1501]);
    record();
    await show([]);
    record();
    if (errors.length) throw errors[0];
    return { trace, batches };
  } finally {
    ui.destroy();
    engine?.dispose();
  }
}
