import { createScrollHandle, createUI, ScrollArea, Text, View } from '../../../src/index.ts';
import { HostNode } from '../../../src/runtime/nodes.ts';
import { present } from '../../../src/present.ts';

// A canvas-scrolled region (scrollMode="canvas") with the rubber band forced on, as on macOS, and a natively
// scrolled one beside it (the browser's own rubber band).
const canvas = present(document.querySelector('canvas'), 'canvas');
const edge = location.search.includes('edge');
const scroll = createScrollHandle();
let presses = 0;
const root = await createUI({
  canvas,
  // '?default' leaves the choice to the library.
  ...(location.search.includes('default') ? {} : { scrollMode: 'auto' as const }),
  autoStart: true,
  elasticScroll: true,
  nativeElasticScroll: edge,
});
const nodes: Record<string, HostNode> = {};
const keep = (name: string) => (node: unknown) => {
  if (node instanceof HostNode) nodes[name] = node;
};
const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => (
    <Text key={i} style={{ fontSize: 16, height: 28 }}>
      {`Row ${i}`}
    </Text>
  ));
const render = (nested = false) =>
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
      <ScrollArea
        {...({ ref: keep('native') } as object)}
        scrollHandle={scroll}
        label="Native list"
        style={{ flex: 1, height: 300 }}
      >
        {nested && (
          <ScrollArea label="Nested" style={{ height: 60 }}>
            {rows(6)}
          </ScrollArea>
        )}
        {edge && <View onPress={() => presses++} label="Action" style={{ height: 30 }} />}
        {rows(40)}
      </ScrollArea>
    </View>,
  );
render();
const elastic = {
  root,
  render,
  scroll,
  presses: () => presses,
  state(name: string) {
    const n = present(nodes[name], name);
    return {
      painted: n.paintedScrollY,
      scrollY: n.scrollY,
      overscrollY: n.overscrollY,
      height: n.box.h,
      max: n.contentHeight - n.box.h,
    };
  },
  /** A trackpad-like wheel over a list (pixel deltas, no notches); returns whether the page's default was taken. */
  wheel(name: string, deltaY: number, ctrlKey = false) {
    const n = present(nodes[name], name);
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
};
export type Harness = { elastic: typeof elastic };
Object.assign(window, { elastic } satisfies Harness);
present(document.querySelector('output'), 'output').textContent = 'ready';
