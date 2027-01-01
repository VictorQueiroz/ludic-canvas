# Scroll ownership and observation

Create a handle once per scrolling region, for example with
`const [scroll] = useState(createScrollHandle)`, and pass it to
`<ScrollArea label="Inventory" scrollHandle={scroll}>`. Size the region explicitly.
Handles have no animation loop and may be created before a root exists. A handle
can attach to only one mounted region at a time, including across roots.

`scrollTo(offset)` and `scrollBy(delta)` queue finite offsets. The next application
frame clamps the command to the newly laid-out content. Negative offsets clamp to
zero. Commands before the first layout are queued; teardown disconnects the handle
and clears pending commands. A detached handle may be attached to a new region.

`getSnapshot()` returns a cached immutable object with `connected`, `mode`, `offset`,
`viewportWidth`, `viewportHeight`, `contentHeight` and `maxOffset`. While a host scrolls
the region natively, `region` is the id the host received with its geometry. Values are local
CSS pixels before visual transforms, independent of DPR. Resizing, wheel, touch,
focus reveal and programmatic commands all use the same layout and clamping.

The content extent includes the furthest child bottom edge plus the region's
bottom padding. An in-flow child also contributes its positive bottom margin
(percentage margins use Yoga's resolved value, including when the available
width exceeds a shrink-wrapped region's final width). Custom layout backends
can supply `marginBottom(node)`; older backends and layout modules fall back
to an estimate based on the region's inner width. Absolute children contribute
their box, not extra margin. Negative margins can move siblings but never shorten
the scroll range below a child's bottom edge. An explicit `scrollContent.height`
still owns the extent of a logical window.

`subscribe(listener)` is a synchronous external-store subscription and returns
an unsubscribe function. Listeners may read the snapshot; use React's
`useSyncExternalStore` for a component subscription. Application notifications can
instead use `onScroll`, coalesced asynchronously after the frame. Do not destroy
the root or reenter `frame()` inside a synchronous store listener.

To put a region in the tab order, use
`<ScrollArea keyboardScroll label="Inventory" style={{ height: 240 }}>` or
set `keyboardScroll` on a labelled `View` with `overflow: 'scroll'`. Set
`tabIndex={-1}` for programmatic focus only. The default is off; browser
scrolling and existing control navigation are unchanged without the opt-in.

With the region or a descendant focused, Up/Down scroll by 48 logical pixels,
Page Up/Down by 85% of the viewport, and Home/End to the limits. Space pages
down and Shift+Space pages up unless Space activates a control. Steps are
immediate and repeatable by default. Editors, composition, modified shortcuts and handlers
that call `preventDefault()` or `stopPropagation()` keep their keys. At an edge
the nearest opted-in ancestor can take over; scrolling never crosses a modal
or a non-participating scroll region. Only movement cancels the platform default.
On browser-native surfaces, the starting offset is read directly from the
viewport, including movement since the last frame.

Set `smoothScrollSteps` to ease the notches of a mouse wheel on canvas regions, as browsers do.
Add `keyboardScroll` as well to ease keyboard navigation. The two options are
independent; neither changes browser-native scrolling ownership. Trackpad deltas,
continuous gesture phases and platform momentum stay direct.

Repeated steps accumulate against the clamped destination, not the intermediate
offset. Each frame closes the remaining distance exponentially (55 ms time
constant) and snaps within half a logical pixel. Reduced motion applies the
destination immediately. A press in the region, precise scrolling or a handle
command interrupts the seek. Commands and focus reveal remain immediate.
Keep supplying frames while scrolling; no independent timer is started.

Editing, composition and caret movement also interrupt a pending destination.
When a native editor handles navigation without forwarding a keydown, send
`{ type: 'editorNavigation', key }` with the focused editor's semantic key.
The host keeps the command; the notification neither edits text nor sets an offset.

A synchronous listener can queue another command on any mounted region of the
same root. The runtime settles it before painting, even without a React commit.
Commands on other roots wait for their own frame. Avoid feedback loops: each
frame allows at most three layout passes and three rounds of synchronous scroll
notifications. Reusing layout does not spend a layout pass. If the next
snapshot still needs another round, the frame throws rather than hanging.

An ordinary ScrollArea retains all its children. Clipping and scrolling alone do
not virtualize content or reduce the number of Yoga nodes.

## Horizontal regions

`scrollAxis="horizontal"` turns a region sideways. `ScrollArea` then lays its
children out in a row by default; with a plain `View`, set `flexDirection: 'row'`
so that children can be wider than the region. The snapshot reports `axis`, and
`offset`, `maxOffset` and `initialScrollOffset` follow it. `contentWidth` is the
laid-out extent and `contentHeight` is the viewport height.

A region responds only to input along its axis:

- **Wheel:** where regions on both axes are under the pointer, an event goes to
  the axis it mostly points along. Shift turns a vertical wheel sideways.
- **Touch:** the first 8 pixels decide. A drag mostly across the touched region
  moves the nearest region around it on the other axis, until the finger lifts.
- **Keyboard:** left and right arrows. Page keys, Space, Home and End go to a
  vertical region if there is one, and otherwise to the horizontal one.
- **Focus:** every region around the target moves by the least that shows it.

Horizontal regions always scroll on the canvas, and so does a vertical region
that contains one. `scrollMode="native"`, `scrollContent` and `VirtualList` are
vertical only.

## Canvas touch momentum

A `ScrollArea`, `VirtualList`, or `View` with `overflow: 'scroll'` coasts after a
touch drag. Set `touchMomentum={false}` to stop where the finger lifts. Other
hosts do not coast unless it is set. It does not select a presentation mode. Browser-native and host-driven scrolling
keep their own momentum. Mouse, pen, wheel and thumb drags do not launch a coast.

The last 90 ms of accepted movement determine release velocity. A pause longer
than 90 ms, a second contact, cancellation or prevented movement/release
suppresses the coast. Speed is capped at 8,000 logical pixels/second and
decays by a factor of 0.998 per millisecond down to 20 pixels/second. The
root samples travel on its frame clock, before publishing offsets. A new
press, focus moving to a child, a scroll command on the active region, or reduced motion
interrupts it. Hiding the region or an ancestor stops the coast permanently.
No timer or application animation loop beyond normal frames is needed.

Offsets stay bounded. At an edge, only unused travel continues into the
nearest enclosing scroll region, and only when it also coasts, uses canvas
scrolling and shares the same layer. Travel stops at modal boundaries.

## Browser-native presentation

WebGPU roots use canvas scrolling. Their diagnostics report visible regions
with no native tiles and identify the WebGL requirement for native scrolling.

Browser roots scroll on the canvas by default. With `scrollMode: 'auto'`, supported
ScrollAreas and VirtualLists use actual DOM overflow containers containing bounded canvas tiles.
By default the browser owns touch dragging, momentum and elastic overscroll. Tiles are
painted from the same mounted HostNode tree and shared WebGL context/fonts;
there is no second React root, additional WebGL context or independent frame loop.
Presses on a tile are matched to the painted control below the pointer.

The default support boundary is a topmost, unscaled scrolling region fully
inside a root-owned canvas. Shared engine contexts, nested scrollers/interior
clips, native editors, custom pointer/wheel handlers, overlapping foreground
content, blocking descendants, hover-only targets without native controls,
unlabeled pressables and unrepresentable browser extents retain canvas scrolling.
This avoids changing custom gesture ownership or editor lifetime.
With `compositor`, text fields scroll with the browser: see below.
The browser host uses native overscroll locally without chaining to the page.
Portable/native hosts retain their canvas/renderer scrolling path.

With `createUI({ nativeElasticScroll: true })`, supported native regions
suppress the browser's local bounce and stretch the clipped tile plane and
its controls together. This is separate from canvas `elasticScroll`.
Only cancelable wheel or single-touch input pulling beyond an edge starts a
stretch. The browser keeps interior pans, momentum and noncancelable events;
a pan already owned by the browser may reach an edge without stretching.
After a pull takes over a touch, reversing first unwinds the stretch, then
moves the native offset until that finger lifts. Pinch gestures and touch
selection never start a pull. Logical scroll offsets stay clamped. Commands,
reduced motion and teardown clear the effect. As with native scrolling,
keep supplying frames to synchronize hit geometry with the moving tiles.

By default on macOS and iOS a trackpad's rubber band applies to both presentations. Native
regions are the browser's own scrollers (`overscroll-behavior-y: contain`), so
they stretch and spring back exactly as a document's scroller does. Canvas regions
draw it themselves (`scroll.ts` `RUBBER_BAND`), following WebKit's macOS
ScrollingEffectsController. Browsers know a wheel event's phase and JavaScript
does not, and browsers coalesce events per frame, so single deltas jitter; the
rubber band reads streams instead (events less than 100 ms apart). A stream that
scrolled the content into an end is a flick arriving there: it bounces, its
velocity (the stream's deltas over the last 60 ms) driving the spring
`(stretch + v·t·0.31)·e^(-t·20/1.6)`, and the rest of that stream is ignored until
it pauses or reverses, however its deltas jitter, as WebKit ignores the rest of a
momentum scroll. A stream that starts at an end is a pull: it stretches with
growing resistance, `extent * (1 - 1 / (overscroll * 0.55 / extent + 1))`, while
the fingers drive it, and once its deltas decay (below 60% of its strongest,
three events running: the fingers lifted and momentum took over) it bounces the
same way; a pull that just stops springs back after 120 ms. The content is home
within about half a second, never held out while a second of momentum runs down.
Between the ends every
delta is applied as it arrives, which is the distance the browser itself scrolls
(the momentum deltas JavaScript receives add up to it). The wheel stays inside the
region, trackpads are told from mouse wheels by their legacy `wheelDelta` (three
times the pixel delta; wheels report notches of 120), and a mouse wheel still
clamps and passes the wheel on at an end. `createUI({ elasticScroll })` forces it
on or off (default: on macOS and iOS). Ctrl + wheel, a trackpad pinch, is left to the browser's zoom and never scrolls a region.

Set `scrollMode="auto"` on a ScrollArea/VirtualList, or `scrollMode: 'auto'`
on createUI, to choose it. A region can override its root's choice, in either direction. `scrollMode="native"` requires a supported surface when it overflows;
unsupported arrangements report an error. `snapshot.mode` reports the actual
presentation after the latest layout and defaults to canvas while disconnected.

Browser offsets are sampled by the owning application frame. Programmatic,
focus and viewport-anchor commands update the native range before writing the
offset, and layout commands retain next-frame ordering. Raw elastic overscroll
is not echoed back as a clamped browser offset. Snapshots remain clamped logical
CSS pixels and may lag compositor motion between application frames.

Tile replay uses the existing root canvas as a temporary viewport and restores
its final drawing pass. Only prepared tiles plus bounded overscan are retained.
`nativeScrollBudgetBytes` defaults to 16 MiB per root for estimated RGBA tile
backing storage, separate from texture/font limits and excluding browser/GPU
overhead. If coverage cannot fit the budget, auto uses canvas presentation.
Very tall extents beyond the browser's scrollable-height limit also fall back.

### With the compositor

With `createUI({ compositor: true })` regions scroll in the canvas by default. Set
`scrollMode` to `auto` or `native`, on the root or on a region, to let the browser scroll
them. The worker then draws the tiles:

- **The browser scrolls while the page is busy,** as far as tiles are ready. Beyond them
  the background of the region shows, without its content. The missing tiles are drawn when the page is free. Give the region a background
  that looks right when empty.
- **All of the budget is used.** Tiles are 128 CSS pixels high. Once a region has moved, a
  quarter of what is not visible stays behind it and the rest is ahead. Regions of one root
  share the budget, after each has what it shows. Raise
  `nativeScrollBudgetBytes` to scroll further without the page.
- **Text fields are drawn on the tiles** and move with them. The invisible input that
  receives the typing lies over the canvas and never changes its place in the document, so
  focus, undo and composition go on when a region changes between the canvas and the
  browser. The page moves that input, so on a touch screen the system's selection handles
  are a little behind a region that scrolls.
- **New content reaches the tiles a frame or two after the page drew it.** The old tiles
  stay until then.
- **A layer around such a region is moved by the page,** so it stops while the page is
  busy. A layer that the worker moves over a region makes it scroll in the canvas. If the
  page is blocked before it can arrange that, the layer passes under the tiles.
- **`nativeElasticScroll` needs the page** for the wheel and for touch.

`frame().nativeScroll` reports region/tile counts, estimated raster bytes, copied
tiles, copy-call time and native replay submissions for that frame. Total draw
calls and profiled submitted quads include replay. Call timing does not measure
GPU completion or presentation; zero retained surfaces does not prove memory
reclamation. Stopping automatic frames does not stop browser physics, so an
application must keep supplying frames to refresh content and virtual windows.
Prepared content can be exhausted during a long task or paused application.

### What a native region costs while the browser scrolls

The browser scrolls a native region on its own (momentum, iOS elastic bounce);
the root keeps out of its way. A frame writes nothing to the scroller
unless something changed: host geometry and content height
are written only on change, and gestures are read without
writing an offset back.

Tiles are repainted only when their pixels can change. A change to the
region's own subtree (props that paint, children, text), its size, or the
root's look (theme, text scale, reduced motion) repaints every tile; a commit
elsewhere in the tree does not, and neither does a re-render that only recreates
callbacks or equal style objects. A pressed, hovered or focused control, an
image whose texture changed (a load completing, a live image's `update()`) and
content that moves (pulses, tweens, flowing lines) repaint only the tiles they
cover. A static image costs nothing after it loads.

### Diagnostics

`root.scrollDiagnostics()` (browser roots) reports every scroll region on screen:
whether the browser or the root scrolls it and, when the root does, what native
scrolling needs (`canvasReason`); its content height in viewports, mounted nodes,
images and moving nodes; retained tiles and raster bytes; and re-rasterization
over the last second with its causes (`content`, `size or look`, `interaction`,
`image`, `animation`). `advice` says, in words, what would serve the user better:

- a VirtualList when a region mounts more than 400 nodes, spans more than 12
  viewports or exceeds the native raster budget (a VirtualList mounts, lays out
  and rasterizes only the visible rows);
- what to change to regain the browser's momentum and iOS bounce when a region
  scrolls on the canvas;
- moving animated content (live images, pulses, flowing lines) out of a region
  that re-rasterizes more than twice its visible tiles a second;
- keeping fast-changing state (timers, sliders, playback) outside a region whose
  content changes more than twice a second.

### Canvas scroll indicator

An overflowing canvas region shows an inset thumb. Drag it to keep the
grabbed point under the pointer, or press elsewhere on the visible track
to center the thumb. The hit track spans the rightmost 14 layout units
and scales with the region. A hidden thumb leaves the content clickable.
The indicator waits 500 ms at rest before using the platform fade duration.
Hover or drag holds it open. A touch release does not retain hover.
Platform-owned scroll regions keep their own scrollbars.
