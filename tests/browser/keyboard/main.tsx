import { useState } from 'react';
import { createScrollHandle, createUI, ScrollArea, Text, TextInput, View } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

// A form in a region inside another region, tall enough that a keyboard covers its lower fields.
const outer = createScrollHandle(),
  inner = createScrollHandle();
const offsets: [outer: number, inner: number][] = [];
let presses = 0;
function Field({ label }: { label: string }) {
  const [value, setValue] = useState('');
  return <TextInput label={label} value={value} onValueChange={setValue} style={{ height: 40, flexShrink: 0 }} />;
}
const gap = (height: number) => <View style={{ height, flexShrink: 0 }} />;
const root = await createUI({ canvas: present(document.querySelector('canvas'), 'canvas'), autoStart: true });
root.render(
  <ScrollArea label="Page" scrollMode="canvas" scrollHandle={outer} style={{ flex: 1 }}>
    {gap(300)}
    <ScrollArea
      label="Form"
      scrollMode="canvas"
      scrollHandle={inner}
      style={{ height: 240, flexShrink: 0, background: '#22344f' }}
    >
      <Field label="First" />
      {gap(140)}
      <Field label="Second" />
      <View label="Save" onPress={() => presses++} style={{ height: 40, flexShrink: 0, background: '#304567' }} />
      {gap(60)}
      <Field label="Last" />
    </ScrollArea>
    <Text>Below the form</Text>
    {gap(400)}
  </ScrollArea>,
);
const note = () => offsets.push([outer.getSnapshot().offset, inner.getSnapshot().offset]);
outer.subscribe(note);
inner.subscribe(note);
const keyboard = {
  root,
  offsets,
  presses: () => presses,
  state: () => ({
    outer: outer.getSnapshot().offset,
    inner: inner.getSnapshot().offset,
    inset: root.keyboard?.inset(),
  }),
  /** Shrink the visual viewport as a keyboard that overlays the page does. No browser automation opens a real one. */
  cover(height: number) {
    const viewport = present(window.visualViewport, 'visual viewport');
    if (height) Object.defineProperty(viewport, 'height', { configurable: true, value: innerHeight - height });
    else Reflect.deleteProperty(viewport, 'height');
    viewport.dispatchEvent(new Event('resize'));
  },
};
export type Harness = { keyboard: typeof keyboard };
Object.assign(window, { keyboard } satisfies Harness);
present(document.querySelector('output'), 'output').textContent = 'ready';
