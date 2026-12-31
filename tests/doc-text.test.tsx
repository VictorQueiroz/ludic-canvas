import { readFile } from 'node:fs/promises';
import { createRef, Profiler, StrictMode, useState, useSyncExternalStore } from 'react';
import { expect, onTestFinished, test, vi } from 'vitest';
import {
  createDocument,
  createHeadlessHost,
  createPortableUI,
  createVirtualFlowHandle,
  DocText,
  Font,
  FontBook,
  RecordingRenderer,
  VirtualFlow,
  View,
  type NodeHandle,
  type TextDocument,
} from '../src/core.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { defaultMetrics } from './support/json.ts';

async function mount(app: React.ReactNode) {
  const host = createHeadlessHost({ width: 320, height: 200 });
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const metrics = defaultMetrics();
  const { width, height } = metrics.atlas;
  const fonts = new FontBook();
  fonts.add(new Font('default', 0, metrics, { handle: 'atlas', width, height, bytes: 0 }));
  const ui = createPortableUI({ host, layout, fonts, renderer: new RecordingRenderer() });
  onTestFinished(() => ui.destroy());
  ui.render(app);
  const words = () => host.semantics.filter((n) => n.role === 'text').map((n) => n.label);
  /** Waits for React, whose commits come in their own time, and paints. */
  const shows = (check: (words: (string | undefined)[]) => void) =>
    vi.waitFor(() => {
      ui.frame();
      check(words());
    });
  return { shows, ui };
}

test('shows its row through edits, and renders again only when its text changed', async () => {
  const doc = createDocument(['zero', 'one']);
  const rendered: string[] = [];
  const { shows } = await mount(
    <View>
      {[0, 1, 2].map((row) => (
        <Profiler key={row} id={String(row)} onRender={(id) => rendered.push(id)}>
          <DocText document={doc} row={row} />
        </Profiler>
      ))}
    </View>,
  );
  const edit = async (change: () => void, expected: string[], again: string[]) => {
    rendered.length = 0;
    change();
    await shows((words) => expect(words).toEqual(expected));
    expect(rendered).toEqual(again);
  };
  await shows((words) => expect(words).toEqual(['zero', 'one']));
  await edit(() => doc.append(['two']), ['zero', 'one', 'two'], ['2']);
  await edit(() => doc.replace(1, 1, []), ['zero', 'two'], ['1', '2']);
  await edit(() => doc.dispose(), [], ['0', '1']);
});

test('follows its props to another row and another document', async () => {
  const first = createDocument(['a', 'b']);
  const second = createDocument(['c']);
  // The numbers of rows are each document's own.
  expect(second.rowId(0)).toBe(first.rowId(0));
  let show = (_next: [TextDocument, number]) => {};
  function App() {
    const [[document, row], set] = useState<[TextDocument, number]>([first, 0]);
    show = set;
    return <DocText document={document} row={row} />;
  }
  const { shows } = await mount(<App />);
  await shows((words) => expect(words).toEqual(['a']));
  show([first, 1]);
  await shows((words) => expect(words).toEqual(['b']));
  show([first, 0]);
  await shows((words) => expect(words).toEqual(['a']));
  show([second, 0]);
  await shows((words) => expect(words).toEqual(['c']));
  second.replace(0, 1, ['d']);
  await shows((words) => expect(words).toEqual(['d']));
});

test('passes the props and the ref of Text on', async () => {
  const doc = createDocument(['words']);
  const ref = createRef<NodeHandle>();
  const { shows, ui } = await mount(<DocText ref={ref} document={doc} row={0} label="Other words" />);
  await shows((words) => expect(words).toEqual(['Other words']));
  expect(ref.current).not.toBeNull();
  ui.destroy();
  expect(ref.current).toBeNull();
});

test('does not decode its row again when its parent renders', async () => {
  const doc = createDocument(['words']);
  let decoded = 0;
  const counted: TextDocument = {
    ...doc,
    text(row) {
      decoded++;
      return doc.text(row);
    },
  };
  let count = (_n: number) => {};
  function App() {
    const [n, set] = useState(0);
    count = set;
    return <DocText document={counted} row={0} label={'Render ' + n} />;
  }
  const { shows } = await mount(<App />);
  await shows((words) => expect(words).toEqual(['Render 0']));
  count(1);
  await shows((words) => expect(words).toEqual(['Render 1']));
  expect(decoded).toBe(1);
});

test('lists a long document without decoding what is far away', async () => {
  const doc = createDocument(Array.from({ length: 20_000 }, (_, i) => `Line ${i}`));
  const read = new Set<number>();
  const watched: TextDocument = {
    ...doc,
    get length() {
      return doc.length;
    },
    get version() {
      return doc.version;
    },
    text(row) {
      read.add(row);
      return doc.text(row);
    },
  };
  const flow = createVirtualFlowHandle();
  function Log() {
    const version = useSyncExternalStore(doc.subscribe, () => doc.version);
    const [rows, setRows] = useState({ version, items: Array.from({ length: doc.length }, (_, i) => i) });
    if (rows.version !== version) setRows({ version, items: Array.from({ length: doc.length }, (_, i) => i) });
    return (
      <VirtualFlow
        label="Log"
        items={rows.items}
        getItemKey={(row) => doc.rowId(row)}
        estimateItemHeight={20}
        handle={flow}
        style={{ flex: 1 }}
        renderItem={(row) => <DocText document={watched} row={row} />}
      />
    );
  }
  const { shows } = await mount(
    <StrictMode>
      <Log />
    </StrictMode>,
  );
  await shows((words) => expect(words).toContain('Line 0'));
  flow.scrollToIndex(15_000, 'start');
  await shows((words) => expect(words).toContain('Line 15000'));
  expect(read.size).toBeLessThan(200);
  const { version, length } = doc;
  const copy = doc.slice({ row: 0, offset: 0, version }, { row: length, offset: 0, version });
  expect(copy.split('\n')).toHaveLength(20_000);
  expect(read.size).toBeLessThan(200);
});
