import { createUI, ScrollArea, Text, View } from '../../../src/index.ts';

// A canvas-scrolled region (scrollMode="canvas") with the rubber band forced on, as on macOS, and a natively
// scrolled one beside it (the browser's own rubber band).
const canvas = document.querySelector('canvas')!;
const root = await createUI({ canvas, autoStart: true, elasticScroll: true });
const nodes: Record<string, any> = {};
const keep = (name: string) => (node: unknown) => {
  if (node) nodes[name] = node;
};
const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => (
    <Text key={i} style={{ fontSize: 16, height: 28 }}>
      {`Row ${i}`}
    </Text>
  ));
root.render(
  <View style={{ flex: 1, padding: 10, gap: 10, flexDirection: 'row' }}>
    <ScrollArea
      {...({ ref: keep('canvas') } as object)}
      label="Canvas list"
      scrollMode="canvas"
      style={{ flex: 1, height: 300 }}
    >
      {rows(40)}
    </ScrollArea>
    <ScrollArea {...({ ref: keep('native') } as object)} label="Native list" style={{ flex: 1, height: 300 }}>
      {rows(40)}
    </ScrollArea>
  </View>,
);
Object.assign(window, {
  elastic: {
    root,
    state(name: string) {
      const n = nodes[name];
      return { scrollY: n.scrollY, overscrollY: n.overscrollY, height: n.box.h, max: n.contentHeight - n.box.h };
    },
    /** A trackpad-like wheel over a list (pixel deltas, no notches); returns whether the page's default was taken. */
    wheel(name: string, deltaY: number, ctrlKey = false) {
      const n = nodes[name];
      const r = canvas.getBoundingClientRect();
      const event = new WheelEvent('wheel', {
        deltaY,
        deltaMode: 0,
        ctrlKey,
        clientX: r.left + n.abs.x + n.abs.w / 2,
        clientY: r.top + n.abs.y + n.abs.h / 2,
        bubbles: true,
        cancelable: true,
      });
      canvas.dispatchEvent(event);
      return event.defaultPrevented;
    },
  },
});
document.querySelector('output')!.textContent = 'ready';
