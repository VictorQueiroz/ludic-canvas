import { createRef } from 'react';
import { expect, test, vi } from 'vitest';
import { createScrollHandle, type NodeHandle, TextInput, type TextInputHandle, View } from '../src/core.ts';
import { NativeScrollPresentation } from '../src/platform/native-scroll.ts';
import { createMotionHarness } from './support/motion-harness.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';

const exit = { opacity: 0, duration: 100 };

test('a delayed composition from a retired editor cannot overwrite its keyed replacement', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const field = createRef<TextInputHandle>();
  const change = vi.fn();
  const form = (value: string) => (
    <View key="form" role="region" id="form" label="Form" exit={exit}>
      <TextInput
        id="name"
        label="Name"
        ref={field}
        value={value}
        onValueChange={change}
        style={{ width: 120, height: 36 }}
      />
    </View>
  );
  const semantic = (id: string) =>
    present(
      ui.host.semantics.find((n) => n.id === id),
      'semantics match',
    );
  await ui.render(form('first'));
  const previous = semantic('name').key;
  const group = semantic('form').key;
  expect(present(field.current, 'mounted node').focus()).toBe(true);
  ui.host.dispatch({ type: 'edit', key: previous, value: 'preedit', composing: true });
  expect(change).toHaveBeenCalledWith('preedit');
  change.mockClear();
  await ui.render(null);
  ui.at(40);
  await ui.render(form('next'));
  ui.host.dispatch({ type: 'compositionend', key: previous, value: 'late' });
  ui.host.dispatch({ type: 'edit', key: previous, value: 'stale', composing: false });
  expect(change).not.toHaveBeenCalled();
  expect(semantic('form').key).not.toBe(group);
  const current = semantic('name').key;
  expect(current).not.toBe(previous);
  expect(semantic('name')).toMatchObject({ parent: semantic('form').key, editor: { value: 'next' } });
  expect(present(field.current, 'mounted node').select()).toBe(true);
  expect(ui.host.focused).toBe(current);
  ui.host.dispatch({ type: 'edit', key: current, value: 'fresh', composing: false });
  expect(change).toHaveBeenCalledWith('fresh');
});

test('a reused presentation does not transfer the previous semantic activation or focus key', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const press = vi.fn();
  const button = (
    <View id="button" label="Button" key="button" onPress={press} exit={exit} style={{ width: 80, height: 36 }} />
  );
  await ui.render(button);
  const previous = nth(ui.host.semantics, 0).key;
  await ui.render(null);
  ui.at(40);
  await ui.render(button);
  ui.host.dispatch({ type: 'focus', key: previous });
  expect(ui.root.activateFocused()).toBe(false);
  ui.host.dispatch({ type: 'activate', key: previous });
  expect(press).not.toHaveBeenCalled();
  const current = nth(ui.host.semantics, 0).key;
  expect(current).not.toBe(previous);
  expect(ui.root.focus('button')).toBe(true);
  expect(ui.host.focused).toBe(current);
  ui.at(90);
  expect(nth(ui.host.semantics, 0).key).toBe(current);
  ui.host.dispatch({ type: 'activate', key: current });
  expect(press).toHaveBeenCalledTimes(1);
});

test('reviving a scroll layer between paints gives its native viewport a fresh offset', async ({ onTestFinished }) => {
  // A native viewport consumes the initial offset on attachment, not on every geometry update.
  const offsets = new Map<number, number>();
  const presentation = new NativeScrollPresentation(
    (geometry) => {
      const active = new Set<number>();
      for (let i = 0; i < geometry.length; i += 8) {
        const id = nth(geometry, i);
        active.add(id);
        if (!offsets.has(id)) offsets.set(id, nth(geometry, i + 6));
      }
      for (const id of offsets.keys()) if (!active.has(id)) offsets.delete(id);
    },
    (id) => offsets.get(id),
    (id, offset) => offsets.set(id, offset),
  );
  const ui = createMotionHarness({ presentation });
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  const list = (scrollHandle: ReturnType<typeof createScrollHandle>) => (
    <View
      key="list"
      role="region"
      label="Rows"
      ref={ref}
      exit={exit}
      scrollHandle={scrollHandle}
      style={{ width: 180, height: 100, overflow: 'scroll' }}
    >
      <View style={{ width: 180, height: 500 }} />
    </View>
  );
  const before = createScrollHandle();
  await ui.render(list(before));
  before.scrollTo(120);
  ui.at(10);
  expect(before.getSnapshot().offset).toBe(120);
  const previousKey = nth(ui.host.semantics, 0).key;
  expect(offsets.get(previousKey)).toBe(120);

  ui.root.render(null);
  await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
  expect(before.getSnapshot().connected).toBe(false);
  const next = createScrollHandle();
  await ui.render(list(next));
  ui.at(20);
  const key = nth(ui.host.semantics, 0).key;
  expect(offsets.has(previousKey)).toBe(false);
  expect(offsets.get(key)).toBe(0);
  expect(next.getSnapshot().offset).toBe(0);
  offsets.set(key, 50);
  expect(presentation.moved()).toBe(true);
  ui.at(30);
  expect(next.getSnapshot().offset).toBe(50);
  next.scrollTo(80);
  ui.at(40);
  expect(offsets.get(key)).toBe(80);
});

test.for([false, true])(
  'retiring a modal releases only its own input scope before paint (nested: %s)',
  async (nested, { onTestFinished }) => {
    const ui = createMotionHarness();
    onTestFinished(ui.destroy);
    const ref = createRef<NodeHandle>();
    const scene = (show: boolean) => (
      <View role="region" label="Page" modal={nested} style={{ width: 120, height: 100 }}>
        <View label="Trigger" focusable id="trigger" style={{ width: 50, height: 20 }} />
        {show && (
          <View modal role="dialog" label="Modal" ref={ref} exit={exit} style={{ width: 50, height: 50 }}>
            <View label="Close" focusable id="close" style={{ width: 50, height: 20 }} />
          </View>
        )}
      </View>
    );
    await ui.render(scene(false));
    expect(ui.root.focus('trigger')).toBe(true);
    await ui.render(scene(true));
    expect(ui.root.focused().id).toBe('close');
    const outside = { x: 180, y: 160 };
    expect(ui.root.isPointerOverUI(outside)).toBe(true);
    ui.root.render(scene(false));
    await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
    expect(ui.root.isPointerOverUI(outside)).toBe(nested);
    expect(ui.root.isPointerOverUI({ x: 5, y: 5 })).toBe(true);
    ui.at(1);
    expect(ui.root.focused().id).toBe('trigger');
  },
);

test('suspending after a commit does not republish a retired editor', async ({ onTestFinished }) => {
  const ui = createMotionHarness();
  onTestFinished(ui.destroy);
  const ref = createRef<NodeHandle>();
  await ui.render(
    <View ref={ref} exit={exit} label="Form" role="region" style={{ width: 200, height: 100 }}>
      <TextInput id="editor" label="Input" value="A" onValueChange={() => {}} style={{ width: 120, height: 36 }} />
    </View>,
  );
  expect(ui.root.focus('editor')).toBe(true);
  ui.root.render(null);
  await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
  ui.host.resize(0, 0);
  ui.root.frame();
  expect(ui.host.semantics).toEqual([]);
  ui.host.resize(400, 300);
  ui.at(1);
  expect(ui.host.semantics).toEqual([]);
  expect(ui.root.focused().none).toBe(true);
});

test.for(['instant', 'reduced', 'none'] as const)(
  'ends capture once when a departure is %s',
  async (mode, { onTestFinished }) => {
    const ui = createMotionHarness({ reducedMotion: mode === 'reduced' });
    onTestFinished(ui.destroy);
    const cancel = vi.fn(),
      press = vi.fn();
    const transition =
      mode === 'none'
        ? undefined
        : { opacity: 0, duration: mode === 'instant' ? 0 : 200, reducedMotion: 'instant' as const };
    await ui.render(
      <View exit={transition} style={{ width: 100, height: 50 }}>
        <View label="Press" onPress={press} onPointerCancel={cancel} style={{ width: 60, height: 40 }} />
      </View>,
    );
    const event = { x: 5, y: 5, button: 0, pointerId: 7, pointerType: 'mouse' };
    ui.host.dispatch({ type: 'pointerdown', ...event });
    expect(ui.host.hasPointerCapture(7)).toBe(true);
    await ui.render(null);
    expect(ui.host.hasPointerCapture(7)).toBe(false);
    ui.host.dispatch({ type: 'pointerup', ...event });
    ui.at(500);
    expect(press).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(mode === 'none' ? 0 : 1);
  },
);

test.for(['paint', 'input'] as const)(
  'a revived control does not inherit capture on the next %s',
  async (boundary, { onTestFinished }) => {
    const ui = createMotionHarness();
    onTestFinished(ui.destroy);
    const previous = vi.fn(),
      replacement = vi.fn(),
      ref = createRef<NodeHandle>();
    const scene = (notify: () => void) => (
      <View
        key="control"
        ref={ref}
        label="Control"
        onPointerCancel={notify}
        onPointerUp={notify}
        onPress={notify}
        exit={exit}
        style={{ width: 60, height: 40 }}
      />
    );
    await ui.render(scene(previous));
    const event = { pointerType: 'mouse', pointerId: 7, button: 0, x: 5, y: 5 };
    ui.host.dispatch({ type: 'pointerdown', ...event });
    expect(ui.host.hasPointerCapture(7)).toBe(true);
    ui.root.render(null);
    await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
    ui.root.render(scene(replacement));
    await vi.waitFor(() => expect(ref.current).not.toBeNull(), { interval: 2 });
    if (boundary === 'paint') ui.at(1);
    else ui.host.dispatch({ type: 'pointermove', ...event });
    expect(ui.host.hasPointerCapture(7)).toBe(false);
    ui.host.dispatch({ type: 'pointerup', ...event });
    ui.at(2);
    expect(previous).not.toHaveBeenCalled();
    expect(replacement).not.toHaveBeenCalled();
  },
);

test.for(['destroy', 'recapture'] as const)(
  'retires a pointer once even if cancellation invokes %s',
  async (action, { onTestFinished }) => {
    const ui = createMotionHarness();
    onTestFinished(ui.destroy);
    const pointer = { pointerType: 'mouse', pointerId: 7, button: 0, x: 5, y: 5 };
    const ref = createRef<NodeHandle>();
    let count = 0;
    function cancel() {
      if (++count !== 1) return;
      if (action === 'destroy') ui.destroy();
      else {
        ui.host.dispatch({ type: 'pointercancel', ...pointer });
        ui.host.dispatch({ type: 'pointerdown', ...pointer, pointerId: 8 });
      }
    }
    await ui.render(
      <View
        ref={ref}
        label="Press"
        onPointerCancel={cancel}
        onPress={() => {}}
        exit={exit}
        style={{ width: 60, height: 40 }}
      />,
    );
    ui.host.dispatch({ type: 'pointerdown', ...pointer });
    ui.root.render(null);
    await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
    ui.root.frame();
    expect(count).toBe(1);
    expect(ui.host.hasPointerCapture(7)).toBe(false);
    expect(ui.host.hasPointerCapture(8)).toBe(action === 'recapture');
  },
);

test.for(['touch', 'mouse'] as const)(
  'revival does not transfer the active %s scroll gesture',
  async (pointerType, { onTestFinished }) => {
    const ui = createMotionHarness();
    onTestFinished(ui.destroy);
    const ref = createRef<NodeHandle>();
    const handle = createScrollHandle();
    const list = (
      <View
        key="rows"
        ref={ref}
        label="Rows"
        scrollHandle={handle}
        style={{ width: 200, height: 100, overflow: 'scroll' }}
        exit={exit}
      >
        <View style={{ width: 200, height: 400, flexShrink: 0, background: '#00ff00' }} />
      </View>
    );
    await ui.render(list);
    const event = { pointerType, pointerId: 9, button: 0, x: pointerType === 'mouse' ? 193 : 20, y: 15 };
    ui.host.dispatch({ type: 'pointerdown', ...event });
    expect(ui.host.hasPointerCapture(9)).toBe(true);
    ui.root.render(null);
    await vi.waitFor(() => expect(ref.current).toBeNull(), { interval: 2 });
    await ui.render(list);
    expect(ui.host.hasPointerCapture(9)).toBe(false);
    ui.host.dispatch({ type: 'pointermove', ...event, y: pointerType === 'mouse' ? 90 : -60 });
    ui.host.dispatch({ type: 'pointerup', ...event });
    ui.at(1);
    expect(handle.getSnapshot()).toMatchObject({ connected: true, offset: 0 });
  },
);
