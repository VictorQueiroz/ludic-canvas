import { Code } from '../code.tsx';

export function Scrolling() {
  return (
    <>
      <p>
        Browser roots use native scrolling for supported <code>ScrollArea</code> and <code>VirtualList</code> surfaces.
        By default the browser owns dragging, momentum and overscroll, moving prepared canvas tiles. React owns
        composition and state, Yoga owns geometry, and the application still supplies frames.
      </p>
      <Code title="Scroll presentation">{`// Automatic native presentation with a safe canvas fallback:
const ui = await createUI({ canvas });
ui.render(<ScrollArea label="Inventory" scrollHandle={scroll}
  style={{ flex: 1 }}>{items}</ScrollArea>);

// Preserve the single-canvas/custom-input path for a region or root:
<ScrollArea scrollMode="canvas" label="Custom gesture area">{items}</ScrollArea>
const gameUI = await createUI({ canvas, context: gameContext, scrollMode: 'canvas' });

// Require native support; unsupported arrangements report an error:
<VirtualList scrollMode="native" {...listProps} />
const mode = scroll.getSnapshot().mode; // 'native' or 'canvas' after layout`}</Code>

      <h3>Horizontal regions</h3>
      <p>
        Set <code>scrollAxis="horizontal"</code> for wide code, tables and card rows. The region lays its children out
        in a row and scrolls with sideways wheel or trackpad input, Shift and a mouse wheel, touch, and the left and
        right arrows when <code>keyboardScroll</code> is set. It can sit inside a vertical region: each wheel event and
        touch drag moves the region along its direction, and focus is revealed on both axes.
      </p>
      <Code title="A wide table in a scrolling page">{`<ScrollArea label="Orders" style={{ flex: 1 }}>
  <ScrollArea label="Order table" scrollAxis="horizontal" keyboardScroll>
    <View style={{ width: 1200, flexShrink: 0 }}>{rows}</View>
  </ScrollArea>
</ScrollArea>`}</Code>
      <p>
        Horizontal regions scroll on the canvas, so a vertical region around one does too. <code>VirtualList</code>,{' '}
        <code>scrollContent</code> and <code>scrollMode="native"</code> are vertical only.
      </p>

      <p>
        The default <code>auto</code> mode supports unscaled, topmost scrolling panels fully inside a root-owned WebGL
        canvas, with labeled pressable children. Shared engine contexts, nested scrollers, interior clipping, native
        editors, custom pointer/wheel handlers, blocking descendants, hover-only targets without native controls,
        overlapping foreground content, unlabeled controls and browser extent/resource limits retain canvas
        presentation. Use <code>native</code> only when your layout guarantees those conditions. Portable hosts use
        canvas presentation. With the <code>compositor</code> option the default is <code>canvas</code>, and native
        regions can contain text fields.
      </p>

      <p>
        The same mounted tree, textures and font registrations render native tiles. <code>VirtualList</code> prepares a
        bounded raster window in addition to its requested row overscan; it still does not mount the full collection.
        Existing scroll/focus commands settle in the next application frame. Snapshots describe the latest frame, while
        native motion can advance between frames. Keep drawing during scrolling so the browser does not outrun the
        prepared tiles.
      </p>

      <p>
        For a consistent edge stretch on native tiles, opt in with{' '}
        <code>{'createUI({ canvas, nativeElasticScroll: true })'}</code>. An outward wheel or one-finger pull can
        stretch the clipped tiles without changing the scroll range. The browser keeps ordinary pans and momentum.
        Noncancelable input stays native, and reduced motion disables the stretch. Leave this off for the browser’s own
        edge feedback.
      </p>

      <p>
        <code>nativeScrollBudgetBytes</code> defaults to 16 MiB of estimated tile RGBA storage per root.{' '}
        <code>frame().nativeScroll</code> reports regions, tiles, estimated bytes and copy-call work. These exclude
        browser/GPU overhead and do not measure presentation. The{' '}
        <a href="/native-scroll/">original comparison experiment</a> explains the validation approach; read{' '}
        <a href="https://github.com/VictorQueiroz/ludic-canvas/blob/main/docs/SCROLLING.md">
          the full scrolling contract
        </a>{' '}
        for the support boundary.
      </p>
    </>
  );
}
