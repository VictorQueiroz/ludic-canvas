import { createUI, createScrollHandle, ScrollArea, Text, View } from '../../../src/index.ts';
import { present } from '../../../src/present.ts';
const canvas = present(document.querySelector('canvas'), 'canvas');
const scroll = createScrollHandle();
const row = createScrollHandle();
const events: unknown[] = [];
const errors: string[] = [];
const root = await createUI({ canvas, autoStart: false, maxDpr: 1, onError: (error) => errors.push(String(error)) });
// ?row puts a horizontal region above the items.
const shelf = new URLSearchParams(location.search).has('row') && (
  <ScrollArea
    label="Shelf"
    scrollAxis="horizontal"
    keyboardScroll
    scrollHandle={row}
    style={{ height: 100, flexShrink: 0, background: '#203040' }}
  >
    {Array.from({ length: 20 }, (_, i) => (
      <View key={i} id={`card-${i}`} label={`Card ${i}`} onPress={() => {}} style={{ width: 80, flexShrink: 0 }}>
        <Text>{`Card ${i}`}</Text>
      </View>
    ))}
  </ScrollArea>
);
root.render(
  <ScrollArea label="Items" scrollHandle={scroll} onScroll={(state) => events.push(state)} style={{ flex: 1 }}>
    {shelf}
    {Array.from({ length: 100 }, (_, i) => (
      <View key={i} id={`item-${i}`} label={`Item ${i}`} onPress={() => {}} style={{ height: 40, flexShrink: 0 }}>
        <Text>{`Row ${i}`}</Text>
      </View>
    ))}
  </ScrollArea>,
);
const frame = () => {
  root.frame();
  present(document.querySelector('output'), 'output').textContent = JSON.stringify(scroll.getSnapshot());
};
async function second(shared = false) {
  const surface = document.createElement('canvas');
  surface.style.cssText = 'display:block;width:160px;height:120px';
  document.body.appendChild(surface);
  const handle = shared ? scroll : createScrollHandle();
  const ui = await createUI({ canvas: surface, onError: (error) => errors.push(String(error)) });
  ui.render(
    <ScrollArea label="Second items" scrollHandle={handle} style={{ flex: 1 }}>
      <View style={{ height: 1000, flexShrink: 0 }} />
    </ScrollArea>,
  );
  return { root: ui, scroll: handle };
}
const scrolling = { root, scroll, row, frame, events, errors, second };
export type Harness = { scrolling: typeof scrolling };
Object.assign(window, { scrolling } satisfies Harness);
function tick() {
  try {
    frame();
    requestAnimationFrame(tick);
  } catch (error) {
    errors.push(String(error));
  }
}
requestAnimationFrame(tick);
