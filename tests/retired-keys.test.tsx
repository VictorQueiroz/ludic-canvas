import { createRef } from 'react';
import { expect, test, vi } from 'vitest';
import { TextInput, type TextInputHandle, View } from '../src/core.ts';
import { createMotionHarness } from './support/motion-harness.ts';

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
  const semantic = (id: string) => ui.host.semantics.find((n) => n.id === id)!;
  await ui.render(form('first'));
  const previous = semantic('name').key;
  const group = semantic('form').key;
  expect(field.current!.focus()).toBe(true);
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
  expect(field.current!.select()).toBe(true);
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
  const previous = ui.host.semantics[0]!.key;
  await ui.render(null);
  ui.at(40);
  await ui.render(button);
  ui.host.dispatch({ type: 'focus', key: previous });
  expect(ui.root.activateFocused()).toBe(false);
  ui.host.dispatch({ type: 'activate', key: previous });
  expect(press).not.toHaveBeenCalled();
  const current = ui.host.semantics[0]!.key;
  expect(current).not.toBe(previous);
  expect(ui.root.focus('button')).toBe(true);
  expect(ui.host.focused).toBe(current);
  ui.at(90);
  expect(ui.host.semantics[0]!.key).toBe(current);
  ui.host.dispatch({ type: 'activate', key: current });
  expect(press).toHaveBeenCalledTimes(1);
});
