import { YogaLayout } from '../../src/wasm/layout.ts';
import { EnumProp, LengthProp, Unit, FLEX_DIRECTION, WRAP } from '../../src/wasm/abi.ts';
import { openEngine } from '../../native/engine/adapter.ts';
import { Mutations } from '../../src/runtime/engine/mutations.ts';
import { Style, State } from '../../src/runtime/engine/wire.ts';

// Diagnostic CPU call cost only. Neither timing is a qualification threshold.
export async function layoutProbe(module: WebAssembly.Module, reference: Uint8Array) {
  const candidate = openEngine(module, 1, 20);
  if (!candidate) throw new Error('Missing layout capability');
  const layout = await YogaLayout.load(reference);
  const root = layout.create();
  const children: number[] = [];
  const frame = new Mutations();
  const samples = 100;
  try {
    frame.create(1, 'view');
    frame.insert(1, 0);
    frame.update(1, Style.flexDirection, 'row');
    frame.update(1, Style.flexWrap, 'wrap');
    layout.setPointScale(2);
    const row = layout.create();
    children.push(row);
    layout.insert(root, row, 0);
    layout.setEnum(row, EnumProp.FlexDirection, FLEX_DIRECTION.row);
    layout.setEnum(row, EnumProp.FlexWrap, WRAP.wrap);
    for (let i = 0; i < 32; i++) {
      const child = layout.create();
      children.push(child);
      layout.insert(row, child, i);
      layout.setLength(child, LengthProp.Width, 0, 15.25, Unit.Point);
      layout.setLength(child, LengthProp.Height, 0, 12, Unit.Point);
      frame.create(i + 2, 'view');
      frame.insert(i + 2, 1);
      frame.update(i + 2, Style.width, 15.25);
      frame.update(i + 2, Style.height, 12);
    }
    candidate.commit(frame.finish());
    function time(run: (w: number) => void) {
      for (let i = 0; i < 20; i++) run(200 + (i % 2));
      const start = performance.now();
      for (let i = 0; i < samples; i++) run(200 + (i % 2));
      return performance.now() - start;
    }
    const baseline = time((w) => layout.calculate(root, w, 200));
    let nodes = 0;
    const engine = time((w) => {
      nodes = candidate.layout(w, 200, 2);
    });
    frame.reset();
    frame.create(34, 'text');
    frame.insert(34, 1);
    frame.text(34, 'Label');
    frame.update(34, State.measuredWidth, 30);
    frame.update(34, State.measuredHeight, 12);
    candidate.commit(frame.finish());
    const measured = candidate.layout(200, 200, 2);
    frame.reset();
    frame.remove(34);
    candidate.commit(frame.finish());
    const released = candidate.layout(200, 200, 2);
    return { nodes, measured, released, baseline, engine, samples };
  } finally {
    for (const child of children.reverse()) layout.free(child);
    layout.free(root);
    layout.dispose();
    candidate.dispose();
  }
}
