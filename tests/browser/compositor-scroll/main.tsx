import { useState } from 'react';
import {
  createScrollHandle,
  createUI,
  createVirtualFlowHandle,
  createVirtualListHandle,
  ScrollArea,
  Text,
  TextInput,
  View,
  VirtualFlow,
  VirtualList,
} from '../../../src/index.ts';
import { present } from '../../../src/present.ts';

// Rows that say in their color which one they are: 40 pixels high, and the next one is a little brighter in green.
const canvas = present(document.querySelector('canvas'), 'canvas');
const scroll = createScrollHandle();
const listHandle = createVirtualListHandle();
const flowHandle = createVirtualFlowHandle();
const log: string[] = [];
const hex = (value: number) => value.toString(16).padStart(2, '0');
const row = (i: number) => `#80${hex((i % 32) * 8)}${hex(Math.floor(i / 32) * 8)}`;
const items = Array.from({ length: 400 }, (_, i) => i);
let change: (next: { editor?: boolean; virtual?: 'list' | 'flow' }) => void = () => undefined;

function Row({ i }: { i: number }) {
  return (
    <View label={`Row ${i}`} onPress={() => log.push(`press ${i}`)} style={{ height: 40, background: row(i) }}>
      {i === 3 && <Text style={{ fontSize: 14, color: '#ffffff' }}>Third</Text>}
    </View>
  );
}
function Scene() {
  const [{ editor, virtual }, set] = useState<{ editor?: boolean; virtual?: 'list' | 'flow' }>({});
  change = set;
  const shared = { label: 'Rows', touchMomentum: true, style: { width: 200, height: 200 } };
  return (
    <View style={{ padding: 20 }}>
      {virtual === 'flow' ? (
        <VirtualFlow
          {...shared}
          handle={flowHandle}
          items={items}
          getItemKey={(i) => i}
          estimateItemHeight={40}
          overscan={0}
          renderItem={(i) => <View style={{ width: 200, height: 40, background: row(i) }} />}
        />
      ) : virtual ? (
        <VirtualList
          {...shared}
          handle={listHandle}
          smoothScrollSteps
          items={items}
          getItemKey={(i) => i}
          getItemLabel={(i) => `Row ${i}`}
          itemHeight={40}
          overscan={0}
          renderItem={(i) => <View style={{ width: 200, height: 40, background: row(i) }} />}
        />
      ) : (
        <ScrollArea {...shared} scrollHandle={scroll} smoothScrollSteps>
          {items.map((i) =>
            editor && i === 11 ? (
              <View key={i} style={{ height: 40, background: row(i) }}>
                <TextInput
                  label="Name"
                  value="Camp"
                  onValueChange={(value) => log.push(`name ${value}`)}
                  style={{ width: 80, height: 30 }}
                />
              </View>
            ) : (
              <Row key={i} i={i} />
            ),
          )}
        </ScrollArea>
      )}
    </View>
  );
}

const root = await createUI({
  canvas,
  clearColor: '#101010',
  scrollMode: 'canvas',
  reducedMotion: false,
  compositor: location.search === '?page' ? false : { software: true },
  onError: (error) => log.push(String(error)),
});
root.render(<Scene />);

// The browser knows no such finger.
Object.assign(canvas, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => true });
function pointer(type: string, y: number, at: number) {
  const { left, top } = canvas.getBoundingClientRect();
  const event = new PointerEvent(type, {
    ...{ pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true },
    ...{ clientX: left + 100, clientY: top + y, button: 0, buttons: type === 'pointerup' ? 0 : 1 },
  });
  Object.defineProperty(event, 'timeStamp', { value: at });
  canvas.dispatchEvent(event);
}
const offset = () =>
  Math.max(...[scroll, listHandle.scroll, flowHandle.scroll].map((handle) => handle.getSnapshot().offset));
const list = {
  log,
  info: () => root.rendererInfo,
  offset,
  change: (next: { editor?: boolean; virtual?: 'list' | 'flow' }) => change(next),
  /** Whether a frame has laid this region out, so that input reaches it. */
  placed: (virtual: 'list' | 'flow') =>
    (virtual === 'list' ? listHandle : flowHandle).scroll.getSnapshot().viewportHeight > 0,
  /** A finger that leaves at a speed in pixels per second. */
  fling(speed: number) {
    const time = performance.now() - 64;
    pointer('pointerdown', 180, time);
    for (let i = 1; i <= 4; i++) pointer('pointermove', 180 - (speed * i * 16) / 1000, time + i * 16);
    pointer('pointerup', 180 - (speed * 64) / 1000, time + 64);
  },
  touch(y = 100) {
    pointer('pointerdown', y, performance.now());
    return offset();
  },
  lift: (y = 100) => pointer('pointerup', y, performance.now()),
  wheel: (deltaY: number, deltaMode: number) => {
    const { left, top } = canvas.getBoundingClientRect();
    canvas.dispatchEvent(
      new WheelEvent('wheel', {
        ...{ deltaY, deltaMode, bubbles: true, cancelable: true, clientX: left + 100, clientY: top + 100 },
      }),
    );
  },
  block(ms: number) {
    const end = performance.now() + ms;
    while (performance.now() < end);
  },
  frames: (count: number) =>
    new Promise<void>((resolve) => {
      const next = () => (count-- > 0 ? requestAnimationFrame(next) : resolve());
      next();
    }),
};
declare global {
  interface Window {
    list: typeof list;
  }
}
window.list = list;
