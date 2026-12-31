import { readFile } from 'node:fs/promises';
import { type ReactNode, useEffect } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  createHeadlessHost,
  createPortableUI,
  createScrollHandle,
  FontBook,
  RecordingRenderer,
  ScrollArea,
  TextInput,
  View,
  type ViewProps,
} from '../src/core.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { present } from '../src/present.ts';

async function fixture(props: ViewProps = {}, children?: ReactNode) {
  const host = createHeadlessHost({ width: 400, height: 300 });
  const layout = await YogaLayout.load(
    new Uint8Array(await readFile(new URL('../assets/layout.wasm', import.meta.url))),
  );
  const ui = createPortableUI({ host, fonts: new FontBook(), renderer: new RecordingRenderer(), layout });
  onTestFinished(() => ui.destroy());
  const scroll = createScrollHandle();
  await new Promise<void>((resolve) => {
    function App() {
      useEffect(() => resolve(), []);
      return (
        <ScrollArea
          id="outer"
          label="Outer"
          keyboardScroll
          {...props}
          scrollHandle={scroll}
          style={{ width: 200, height: 100 }}
        >
          {children}
          <View style={{ height: 500, flexShrink: 0 }} />
        </ScrollArea>
      );
    }
    ui.render(<App />);
  });
  ui.frame();
  function key(key: string, options: Record<string, boolean> = {}) {
    const handled = host.dispatch({ type: 'keydown', key, ...options });
    ui.frame();
    return { handled, offset: scroll.getSnapshot().offset };
  }
  return { ui, host, key };
}

it('tabs to the region and clamps repeated key steps to its layout extent', async () => {
  const { key, host } = await fixture();
  expect(key('Tab').handled).toBe(true);
  expect(host.focused).toBe(
    present(
      host.semantics.find((n) => n.id === 'outer'),
      'semantics match',
    ).key,
  );
  expect(key('ArrowDown')).toEqual({ handled: true, offset: 48 });
  expect(key('ArrowDown', { repeat: true }).offset).toBe(96);
  expect(key('ArrowUp').offset).toBe(48);
  expect(key('PageDown').offset).toBe(133);
  expect(key(' ').offset).toBe(218);
  expect(key(' ', { shiftKey: true }).offset).toBe(133);
  expect(key('PageUp').offset).toBe(48);
  expect(key('End').offset).toBe(400);
  expect(key('ArrowDown')).toEqual({ handled: false, offset: 400 });
  expect(key('Home').offset).toBe(0);
});

it('preserves focused activation, handlers, composition, and shortcuts', async () => {
  const press = vi.fn();
  const { ui, key } = await fixture(
    { tabIndex: -1 },
    <View
      id="item"
      onPress={press}
      label="Item"
      style={{ height: 30, flexShrink: 0 }}
      onKeyDown={(e) => {
        if (e.key === 'PageDown') e.preventDefault();
        if (e.key === 'End') e.stopPropagation();
      }}
    />,
  );
  expect(key('Tab').handled).toBe(true);
  expect(key(' ').offset).toBe(0);
  expect(press).toHaveBeenCalledOnce();
  expect(key('PageDown')).toEqual({ handled: true, offset: 0 });
  expect(key('End')).toEqual({ handled: false, offset: 0 });
  for (const flag of ['metaKey', 'altKey', 'ctrlKey', 'shiftKey', 'isComposing'])
    expect(key('ArrowDown', { [flag]: true })).toEqual({ handled: false, offset: 0 });
  expect(key('ArrowDown').offset).toBe(48);
  expect(ui.focus('outer')).toBe(true);
  expect(key('End').offset).toBe(430);
});

it('hands off at the inner edge to an opted-in ancestor', async () => {
  const inner = createScrollHandle();
  const { ui, key } = await fixture(
    {},
    <View
      id="inner"
      label="Inner"
      keyboardScroll
      scrollHandle={inner}
      style={{ overflow: 'scroll', height: 60, flexShrink: 0 }}
    >
      <View style={{ height: 160, flexShrink: 0 }} />
    </View>,
  );
  expect(ui.focus('inner')).toBe(true);
  expect(key('End')).toEqual({ handled: true, offset: 0 });
  expect(inner.getSnapshot().offset).toBe(100);
  expect(key('ArrowDown')).toEqual({ handled: true, offset: 48 });
  expect(key('ArrowUp')).toEqual({ handled: true, offset: 48 });
  expect(inner.getSnapshot().offset).toBe(52);
});

it.each([{ keyboardScroll: false }, { disabled: true }])('does not focus or intercept keys for %o', async (props) => {
  const { key, ui } = await fixture(props, <View id="item" focusable label="Item" style={{ height: 20 }} />);
  expect(ui.focus('outer')).toBe(false);
  expect(ui.focus('item')).toBe(true);
  expect(key('PageDown')).toEqual({ handled: false, offset: 0 });
});

it('does not consume the editor’s own navigation or typing', async () => {
  const { ui, key } = await fixture({}, <TextInput id="editor" label="Field" value="" onValueChange={() => {}} />);
  expect(ui.focus('editor')).toBe(true);
  for (const action of ['ArrowDown', 'End', ' ', 'PageDown'])
    expect(key(action)).toEqual({ handled: false, offset: 0 });
});

it.each(['modal', 'independent'])('does not escape a nested %s boundary', async (kind) => {
  const { ui, key } = await fixture(
    {},
    <View
      modal={kind === 'modal'}
      role={kind === 'modal' ? 'dialog' : 'region'}
      style={{ overflow: kind === 'modal' ? 'hidden' : 'scroll', height: 60, flexShrink: 0 }}
    >
      <View focusable id="item" label="Item" style={{ height: 20 }} />
    </View>,
  );
  expect(ui.focus('item')).toBe(true);
  expect(key('ArrowDown')).toEqual({ handled: false, offset: 0 });
});
