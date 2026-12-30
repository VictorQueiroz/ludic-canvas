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
import { Geometry } from '../../src/runtime/engine/wire.ts';

export async function windowProbe(yoga: Uint8Array, module?: WebAssembly.Module) {
  const layout = await YogaLayout.load(yoga);
  const engine = module && openEngine(module, 1, 36);
  if (module && !engine) throw new Error('Missing geometry');
  const batches: number[] = [];
  const errors: unknown[] = [];
  const host = createHeadlessHost({ width: 200, height: 100 });
  const commits = new CommitBridge((bytes) => {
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
  function record() {
    const passes = ui.frame().profile!.layoutPasses;
    const boxes = engine?.geometry(200, 100, 1);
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
