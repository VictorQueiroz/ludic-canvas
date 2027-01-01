import {
  withAnimation,
  Font,
  FontBook,
  validateFontMetrics,
  createHeadlessHost,
  createPortableUI,
  RecordingRenderer,
  type LayoutBackend,
} from '../../src/core.ts';
import { Edge, LengthProp, Unit } from '../../src/wasm/abi.ts';
import metrics from '../../assets/default-font.json';
import { App } from '../../examples/portable/App.tsx';
import { exactly } from '../support/narrow.ts';
import { present } from '../../src/present.ts';

export async function contract(createLayout: () => Promise<LayoutBackend> | LayoutBackend) {
  let checks = 0;
  const check = (value: unknown, message: string) => {
    checks++;
    if (!value) throw new Error(message);
  };
  const kept: (() => number)[] = [];
  for (const value of [1, 2, 3]) kept.push(() => value);
  check(kept.map((read) => read()).join() === '1,2,3', 'Each turn of a loop has its own variable');
  const layout = await createLayout();
  const parent = layout.create(),
    child = layout.create();
  layout.setLength(child, LengthProp.Margin, Edge.Bottom, 10, Unit.Percent);
  layout.insert(parent, child, 0);
  layout.calculate(parent, 400, 200);
  check(layout.marginBottom?.(child) === 40, 'Resolved percentage margin');
  const nodes = new Uint32Array([parent, child]),
    boxes = new Float32Array(8),
    moved = new Uint32Array(2);
  check(layout.readChangedLayouts?.(nodes, boxes, moved), 'First layout read');
  check(boxes[2] === 400 && boxes[3] === 200, 'Layout box');
  check(layout.readChangedLayouts?.(nodes, boxes, moved) === 0, 'Unchanged layout read');
  layout.setLength(child, LengthProp.Height, 0, 30, Unit.Point);
  layout.calculate(parent, 400, 200);
  check(layout.readChangedLayouts?.(nodes, boxes, moved) === 1 && moved[0] === 1, 'Changed layout read');
  check(boxes[7] === 30, 'Changed layout box');
  layout.remove(parent, child);
  layout.free(child);
  layout.free(parent);
  layout.dispose();

  const roots = [];
  const failures: unknown[] = [];
  for (let i = 0; i < 2; i++) {
    const fonts = new FontBook();
    fonts.add(
      new Font('default', 0, validateFontMetrics(metrics), {
        handle: 1,
        width: metrics.atlas.width,
        height: metrics.atlas.height,
        bytes: 0,
      }),
    );
    const host = createHeadlessHost({ width: 720, height: 640, scale: 2 }),
      renderer = new RecordingRenderer();
    const ui = createPortableUI({
      host,
      renderer,
      fonts,
      layout: await createLayout(),
      reducedMotion: true,
      onError(error) {
        failures.push(error);
      },
    });
    // Commit each root synchronously before sampling its first frame. This
    // exercises the same contract on hosts with different task schedulers.
    withAnimation(0, () => ui.render(<App />));
    if (failures.length) throw failures[0];
    roots.push({ ui, host, renderer });
  }
  const [a, b] = exactly(roots, 2);
  a.ui.frame(0);
  b.ui.frame(0);
  const initial = a.ui.inspect();
  const semantics = [a.host.semantics];
  check(a.renderer.frame.commands.length > 1000, 'No drawing commands');
  check(a.ui.isPointerOverUI({ x: 50, y: 140 }), 'Pointer occupancy');
  a.host.activate('increment');
  a.ui.frame(16);
  check(JSON.stringify(a.ui.inspect()).includes('Count: 1'), 'React activation');
  check(JSON.stringify(b.ui.inspect()).includes('Count: 0'), 'Root isolation');
  a.host.activate('open-dialog');
  a.ui.frame(32);
  check(a.host.focused === a.host.semantics.find((n) => n.id === 'close-dialog')?.key, 'Modal focus');
  a.host.activate('increment');
  a.ui.frame(48);
  check(JSON.stringify(a.ui.inspect()).includes('Count: 1'), 'Background activation');
  a.host.activate('close-dialog');
  a.ui.frame(64);
  const editor = present(
    a.host.semantics.find((n) => n.id === 'name'),
    'semantics match',
  );
  a.host.dispatch({ type: 'edit', key: editor.key, value: 'Ada', composing: false });
  a.ui.frame(80);
  check(JSON.stringify(a.ui.inspect()).includes('Hello, Ada.'), 'Controlled editing');
  semantics.push(a.host.semantics);
  a.host.resize(480, 400, 1);
  a.ui.frame(96);
  check(a.renderer.frame.width === 480, 'Resize');
  const resized = a.ui.inspect();
  semantics.push(a.host.semantics);
  withAnimation(0, () => a.ui.render(null));
  a.ui.frame(112);
  check(a.host.semantics.length === 0, 'Editor removal');
  semantics.push(a.host.semantics);
  withAnimation(0, () => a.ui.render(<App />));
  a.ui.frame(128);
  check(a.host.semantics.find((n) => n.id === 'name')?.editor?.value === 'Explorer', 'Editor reset');
  semantics.push(a.host.semantics);
  a.ui.destroy();
  b.ui.frame(112);
  b.ui.destroy();
  check(a.host.destroyed && b.host.destroyed && a.renderer.destroyed && b.renderer.destroyed, 'Teardown');
  if (failures.length) throw failures[0];
  return { initial, resized, semantics, checks };
}
