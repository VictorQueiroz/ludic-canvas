# Portable runtime and macOS proof

This is the first portability milestone: a shared React UI runs in the browser
and in a standalone macOS application using Hermes, native Yoga and Skia/Metal.
The native entry point is experimental. [Linux](#the-linux-host) and
[Windows](#the-windows-host) hosts followed. Android and iOS hosts are future work; this milestone does not claim support for them.

[PLATFORM.md](PLATFORM.md) describes where this is going: shared C++23 services with
thin adapters for each platform.

## Architecture

```mermaid
flowchart TD
  App[Shared React components] --> Core[Retained tree, layout styles, painting and interaction]
  Core --> Layout[LayoutBackend]
  Core --> Draw[RenderContext]
  Core --> Host[PlatformHost]
  Layout --> Wasm[Browser: Yoga WASM]
  Layout --> Native[Native: Yoga through JSI]
  Draw --> GL[Browser: direct WebGL batching]
  Draw --> Skia[Native: command buffer to Skia]
  Host --> DOM[Browser: events, DOM editors and accessibility]
  Host --> OS[macOS: AppKit events, editors and accessibility]
```

React continues to run at runtime. The build bundles TypeScript/TSX into
JavaScript, compiles that bundle into Hermes bytecode, and packages it with a
compiled native host. It does not translate arbitrary React code into Swift,
Kotlin or C++, and it does not use a WebView. Application state and frame-loop
ownership remain with the application.

`ludic-canvas` preserves the browser API. `ludic-canvas/core` exports components,
`createPortableUI`, platform contracts, `CommandRenderer`, `RecordingRenderer`
and `createHeadlessHost`. `ludic-canvas/native` adds `createNativeUI` for a
compatible embedding. Both portable entry points typecheck without DOM libs.

The browser keeps its direct WebGL batch. Recording and replay are used by the
native adapter and tests, so existing browser frames do not acquire another
command-copy pass.

## Build and run the proof

From this repository checkout, use Node 26, macOS 26 or later, Xcode with its command-line tools, CMake, Ninja
and Python 3. The acquired build is Apple silicon; Intel Macs and older macOS
versions have not been qualified. Initial dependency compilation takes several
minutes. Sources are cached under `.toolchain/native`, and outputs under
`build/native`; neither directory is published in the npm package.

```sh
npm ci
npm run native:build
npm run native:test
open build/native/app/ludic-native.app
```

The `native-macos` check builds the host and runs `native:test` on the standard
macOS 26 ARM64 runner. Its dependency cache key includes source pins, build flags,
architecture, workspace path and the recorded Xcode/SDK/compiler/tool versions.
Builds and tests still run on cache hits. Toolchain details, logs and contract
results are uploaded as `native-macos-report`; the job does not exercise
interactive editing or establish device/performance support.

In the runner's logged-in GUI session, `npm run native:test:host` additionally checks
retained submission and legacy fallback, AppKit startup-error cleanup and an
event callback that destroys its own surface
before throwing. It checks error reporting, exit status and native ownership
counters. Interactive editing, accessibility and Metal rendering still require
the separate host smoke checks below.

### The host with a compositor thread

A second macOS host draws with [`native/compositor`](../native/compositor/README.md) instead of
Skia, on a thread of its own. It is an option; the host above stays the default.

```sh
npm run native:build -- --renderer compositor
npm run native:test:compositor
open build/native/app/ludic-compositor.app
```

Applications use the same `createNativeUI`. The window scrolls regions by itself, and its text
fields and scrollbars move in the same transaction as the picture. The differences today:

- The application has a thread of its own. Text fields, the scrollbar, scrolling and
  accessibility work while it is busy, and the application hears of them afterwards.
- A key that the application does not handle reaches the text field a moment later, once the
  application has said so.
- An application that stays busy for five seconds after its user quits is interrupted. One that
  never returns cannot react to its window's close button.
- Accessibility reports an element where the application last painted it. A region that the
  window has scrolled meanwhile is ahead of that. Text fields are exact.
- Text comes from font atlases unless `nativeText` is on, as in the host above. The pixels of such text
  match Skia's on the same Mac. Turned or very large text is filtered, and differs from it. Small emoji on a
  Retina display fill their place in the line, where Skia draws them too small.
- A layer with a rounded clip blurs what is below it only if it has drawn nothing of its own yet.
- A region stops at its ends, without a rubber band. Trackpad momentum still works, because
  macOS sends it as scrolling.
- Nested regions, sideways regions, and regions with `onWheel` or `scrollContent` scroll
  through the application, as before.
- Content up to 6000 points is painted whole. Of longer content, two screens in each
  direction are ready. Beyond them a region is empty until the application has painted.
- OpenGL ES comes from ANGLE over Metal, built from pinned sources by `npm run native:angle`. Its two
  libraries take 4.1 MB. The first build takes minutes and about 1 GB in `.toolchain`.

`native:test:compositor` needs a logged-in session. It scrolls a region, drags its scrollbar,
types, keeps the application busy meanwhile, and checks that errors leave nothing behind. With
`-- --sanitize` it repeats this under the address, undefined and thread sanitizers.

### The Linux host

It draws with the same compositor, in a GTK 4 window.

```sh
sudo apt-get install ninja-build libgtk-4-dev libgles2 libegl1    # Ubuntu 24.04
npm run native:build:desktop
build/native/desktop/application/ludic-desktop
```

The build needs a C++23 compiler, CMake, Ninja and GTK 4.14 or newer. `CC` and `CXX` choose the compiler;
CI uses Clang 18. `--entry` and `--assets` work as for macOS. OpenGL ES is the system's own, which is Mesa on
most computers. An application needs GTK 4 and OpenGL ES on the computer that it runs on.

GTK is only in `native/desktop/linux`. The rest of `native/desktop` is plain C++ for the hosts that follow.

- The application has a thread of its own, as on macOS, and the same rules for keys, a busy application and
  the close button hold.
- Text fields are GTK's own. GTK draws them in the same frame as the compositor's picture below them, so they
  cannot drift apart.
- Accessibility tools see one GTK widget for each semantic node, through AT-SPI. They can press buttons, move
  sliders and edit text.
- Pictures follow GTK's frame clock, which follows the display. A hidden window gets four in a second.
- Each finished picture is copied from the graphics card to memory, and GTK copies it back. That costs time
  which grows with the window. Sharing it without a copy is future work.
- Text comes from font atlases. `nativeText` is not available.

`dbus-run-session -- xvfb-run --auto-servernum npm run native:test:desktop` runs the same contract as the macOS
host, and then acts from outside with X events and AT-SPI. That last part also needs a window manager in the
session; the `native-linux` CI job has the whole command and its packages. The job draws in software on a virtual
display. It does not show that an input method or a screen reader works, how smooth motion is on a real
display, or anything about Wayland or a fractional scale.

`npm run native:build:desktop -- --headless` builds a host without windows, which runs the same contract on any
system.

### The Windows host

It shares everything but the window with the Linux host, and draws through ANGLE over Direct3D 11.

```sh
npm run native:angle
npm run native:build:desktop
build/native/desktop/application/ludic-desktop.exe
```

The build needs Visual Studio with C++, Clang, CMake, Ninja and Python. Its directory holds the program and ANGLE's
three libraries, which take 10.2 MB. Programs need Microsoft's Visual C++ runtime on the computer.

- Text fields are Windows' own edit controls, painted over the compositor's picture. A half-transparent text color
  shows opaque in them, and a field does not take the opacity of its node.
- Accessibility tools see the semantic nodes through UI Automation. Text fields describe themselves, and come after
  the other nodes of the window.
- Pictures follow the clock that Windows 11 has for its displays, or `DwmFlush` before that. Scrollbars still fade
  on a timer.
- Pictures are copied through memory, and `nativeText` is not available, as on Linux.

`npm run native:test:desktop` needs a logged-in session. The `native-windows` CI job runs it, with real input events
and a UI Automation client. It does not show that an input method or a screen reader works, how smooth motion is on a
real display, or what happens on displays with different scales.

`examples/portable/App.tsx` is used unchanged by every host. The browser entry
is available at `/examples/portable/` with `npm run test:browser:serve`.
The native entry is intentionally small:

```tsx
import { createNativeUI } from 'ludic-canvas/native';
import { App } from './App';

const ui = createNativeUI({ title: 'My interface', width: 720, height: 640 });
ui.render(<App />);
```

For a different entry and bundled assets:

```sh
npm run native:build -- --entry path/to/native.tsx --assets path/to/resources
```

The build alias maps shared `ludic-canvas` imports to the core entry. In this
checkout, a native entry may import `src/native.ts` directly; package imports
use the corresponding published declarations/build. Use bundle-relative font
and image paths. Native apps do not implicitly fetch URLs or rasterize SVGs.
The existing offline font-atlas CLI remains the font preparation step.

Dependencies and archive checksums are pinned in
[`tools/native/dependencies.json`](../tools/native/dependencies.json).
Hermes bytecode and the embedded runtime are built from the same source revision.
The native application includes dependency license files and build metadata.
The proof is a local development bundle, without signing, notarization,
installer, app-store or automatic-update packaging.

## Adapter contracts

| Boundary         | Responsibility                                                                                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LayoutBackend`  | Root-owned layout configuration, node lifetime, measurement callbacks and bulk box reads. Native IDs are opaque integers, never truncated pointers.                               |
| `RenderContext`  | Rectangles, borders, gradients, images, atlas glyphs, glows, lines and rectangular clipping. Coordinates are device pixels with a top-left origin; colors are premultiplied RGBA. |
| `PlatformHost`   | Logical surface size and scale, normalized input, native focus/editors, semantic output, announcements and scheduling.                                                            |
| `PortableImages` | Asset lookup, preload, invalidation, byte accounting and release.                                                                                                                 |

`createPortableUI` takes ownership of the supplied services. Each root gets a
separate layout context, renderer, host and image provider. The renderer/host
owns texture handles, including font atlases. Destroy cancels the root frame
loop, unmounts React and releases services; it is idempotent. A custom scheduler
must supply a monotonic millisecond clock. React also needs ordinary JavaScript
timers and microtasks; the Hermes embedding installs them before loading a bundle.

The native runtime is accessed only on its owning thread: the window's thread in the host with
Skia, and the application's own in the host with a compositor. There the window's thread never
waits for the application. The application waits for it only to open a window. JSI callbacks and
layout measurement closures are released before destroying Hermes. Automatic
frames currently use host timers, rather than display synchronization.
Closing a window destroys its root; quitting the app closes every owned root
before shutting down the VM. The proof supplies timers, microtasks, a clock and
console output, but no DOM, Node, network-fetch or Intl APIs.

Failed automatic-frame startup and cancellation still release owned services.
Native hosts catch JavaScript exceptions while Hermes is alive, and runtime
shutdown does not invoke application callbacks. A rejected drawing command
restores the caller's canvas state before propagating its error.

`CommandRenderer` emits fixed-width float records plus a separate resource table
in one submission per frame. Protocol version and stride are exported. The buffer
is borrowed until the next frame; retaining backends copy it. `drawCalls` reports
backend submissions, not measured GPU execution or a comparable native/WebGL
performance score. `RecordingRenderer` acquires commands without rendering pixels.

Pointer hits and wheel routing share the same paint-order logic on both hosts.
`isPointerOverUI({ x, y })` uses root-local logical coordinates. Browser events
use `clientX/clientY`, including when they also expose `x/y` aliases. A host
without browser viewport coordinates treats the compatibility form as root-local.

## Retained layer protocol

Version 1 remains the default (`DRAW_COMMAND_VERSION`).
Version 2 is opt-in for a producer and consumer that share
a lifetime. It adds **display list** reuse and local transforms, without
requiring a native motion compositor. The portable decoder reconstructs a complete
list, not pixels.

```ts
import { CommandRenderer, RetainedLayerDecoder } from 'ludic-canvas/core';

const decoder = new RetainedLayerDecoder(); // one per surface
const writer = new CommandRenderer(
  (submission) => {
    const full = decoder.decode(submission);
    // Store or draw the complete balanced list, including local transforms.
    present(full);
  },
  { version: 2 },
);
```

The native adapter opts in only for a bridge with `drawVersion === 2`, passing
the draw version as a seventh argument to `submit`. Otherwise it sends the six
original arguments. The bridge ABI version is independent. A host must not opt
in unless it understands retained lists and local drawing state. Timeline
playback requires a separate [sidecar negotiation](HOST_TIMELINES.md).

The bundled macOS proof host advertises version 2 while still accepting the
original six arguments as version 1. Each surface retains one expanded frame
with strong references to its Skia images. Submissions advance that frame even
without a drawable; redraws do not need the original resource registrations.
Both submitted and expanded command buffers are limited to 64 MiB. A version 1
submission replaces all retained layers. A rejected submission clears the frame.

Every record still occupies 24 floats. Operations 0–7 keep their version 1
layout. Both versions allow **8 — TextRun** only on hosts with native text.
Fields 1–4 hold a positive 24-bit run ID, x, y and positive draw scale. Fields
5–12 carry premultiplied RGBA for the base and emphasis colors. Run IDs are
not texture slots. Do not reassign an ID while a displayed or retained frame
can still reference it. Fields 13–14 are zero for a whole run. With draw and
text version 2 they can instead hold 2 and a one-based fragment index. The
origin is still the paragraph origin. Reject other formats and invalid indices.
Version 2 adds these records:

- **9 — LayerOpen.** Fields 1–15 are id, x, y, width, height, anchorX, anchorY,
  opacity, translateX, translateY, scaleX, scaleY, rotation, corner radius and
  clip (0 or 1). IDs are positive 24-bit integers, stable for a layer's lifetime
  and unique within a surface submission. Subsequent records are in local
  device pixels. For anchor A = (anchorX × width, anchorY × height), map a
  point p into its parent as (x, y) + A + translation + rotate(scale(p − A)).
  Rotation is clockwise in radians. Apply opacity to the group and, when
  requested, clip to its local rounded bounds. Local clip resets do not remove
  ancestor clips.
- **10 — LayerReuse.** The same header, with current placement and the previous
  successful submission's content, including nested layers. No matching close.
- **11 — LayerClose.** End the most recent open layer and restore parent state.

Use `openLayer(id, properties)` and `closeLayer()` inside a frame only when the
methods are present. Submit all content each time; the writer compares nested
branches and texture identities, not transient resource slots. It compacts only
the submission, so replay ranges keep addressing the full source. A replay can
include balanced layer pairs, but moving a range with layer records requires
a new walk. Layer records do not contribute to the quad count.

Decode each submission **once, in order**, even if no drawable is available.
Re-present the returned owned frame instead of decoding the same delta again.
Keep referenced textures alive until no retained or displayed list needs them.
Absent layers expire at the next successful submission. Throw synchronously
from the submission callback on rejection; the writer then sends full content
next time. Invalid streams clear decoder state. On teardown or loss of continuity,
clear the decoder and recreate the writer before resuming.

### Retain a View

```tsx
<View layer style={{ width: 200, height: 80, translateX: offset, overflow: 'hidden' }}>
  <Text>Moves as one display list</Text>
</View>
```

A layer-capable renderer records this View and its descendants in local
coordinates. Changing placement alone can reuse the entire list. Placement-only
layers keep scale and per-primitive opacity in the draw commands. Nested layers
retain their own IDs and clips. Removing `layer` folds the content back into its
parent unless the node is automatically promoted. This is not a bitmap cache.

A settled placement layer outside an ancestor clip may be absent from the
submission when none of its content reaches the clip. Overflowing children
still paint, and clipped controls remain available for scroll-to-focus.
Visible empty layers stay explicit. Hosts that provide `presentedTransforms`
keep full display lists because they can move layers between submissions.

### Transform a group

```tsx
<View style={{ width: 120, height: 80, anchorX: 0, anchorY: 0, rotate: Math.PI / 6, scaleX: 1.5 }}>
  <Text>Turns around the top left</Text>
</View>
```

Transforms with a custom pivot, rotation or independent axis scales promote
the node to a layer. So do transitions, timelines, active transform
transactions, entrances, breathing effects, and
motion on hover or press. The resulting group is transformed and faded once,
including all its children, instead of fading each overlapping primitive
independently. Changing only the transform or opacity can reuse its local
content. Raw line endpoints are relative to the parent: wrap a line in a
transformed View to turn it.

`anchorX` and `anchorY` are fractions of the box (default 0.5).
`rotate` is clockwise in radians. `scaleX` and `scaleY` multiply `scale`.
Renderers without layer methods, including browser batches, paint inline:
they honor the pivot, approximate nonuniform scale by its geometric mean,
and ignore rotation.

A host presenting different transforms between frames can implement
`PlatformHost.presentedTransforms()`. Return a snapshot keyed by layer ID,
including each ancestor layer. Values are **composed** CSS-space affine
transforms `[a,b,c,d,tx,ty]`, mapping local CSS point `(x,y)` to surface
point `(a*x+c*y+tx,b*x+d*y+ty)`. Convert device translations to surface
units before reporting. Return `undefined` to use submitted geometry;
missing or singular layers in a supplied snapshot are not hit targets.

Pointer and wheel events sample the presentation at dispatch. Each control
and clipping ancestor is tested in its own coordinates. On each painted
frame the host receives axis-aligned semantic and editor rectangles; this
does not rotate platform editor widgets. Submit a frame to resynchronize
them after host-side motion.

## Portable subtree replay

A recording renderer still receives a complete logical scene every frame (with
references allowed for version 2). The
painter always visits the root. It can copy a stable branch from the preceding
submission instead of constructing its commands again. With profiling enabled,
`walkedNodes` counts actual visits and `paintedNodes` counts visible nodes in
paint order, including replay. Neither is a timing measurement.

Each record indexes commands, visible nodes, ordered pointer targets and image
requests relative to its parent. A parent token identifies the walk that made
those offsets valid. This keeps unchanged descendants addressable when an earlier
sibling grows, without accidentally using ranges from detached children. Focus and
accessibility read current node props from the resulting lists. Image requests
are repeated at their original pixel sizes; a changed resource, including a newly
ready or released image, requires drawing again. Treat styles and texture metadata
as immutable and replace a texture object when its geometry or mask changes.

Reuse requires contiguous recording generations, a completed paint, matching
frame and parent inputs, and a clean path through the tree. A failed submission,
a backward clock step or changing font registrations breaks continuity. Scroll
containers, editors, lines, entry effects and active interpolation are walked.
Only plain, unscaled view branches with exact integer translations at unit DPR
can move as a block. Each descendant must fit inside the same external clip before
and after the move. Internal clips, text, decoration overhang and partial visibility
fall back to traversal. A branch that lies outside its clip before and after the
frame has nothing to draw, so it moves by any distance without being walked, on
every renderer. Its boxes stay current for input and accessibility. A renderer
without recording walks everything else. Native scroll tile passes do not use the
cache. No browser swap-chain contents are assumed to persist.

## Opt-in cell reuse

Use `<View reusePaint>` for a layout-only wrapper and
`<Text reusePaint style={{ color: '#edf2ff' }}>Status</Text>` for a plain
atlas or native label. This path also works without command recording. The
initial paint establishes motion targets; stable cells can then skip blend
and transform sampling. Atlas labels look up shaped text in the owning font
book. Native labels check the node’s current paint slot against the shaping
provider, content, width and resolved text style. Neither path keeps a second
cache of glyphs or run IDs. Hit testing, focus, clipping, child traversal and
current layout positions are still evaluated by the ordinary painter.

The flag is a hint. Changes to props, input, selection, parent scale or opacity,
unsupported decorations, active transitions and richer text use ordinary
painting. Eviction, replacement, width or text-scale changes force a fresh
lookup. Supply immutable props and styles.

## Portable pixel sources

Portable roots expose `createImage(pixels, width, height)` and
`releaseImage(src)`. To enable uploads, implement both `create` and `release`
on `PortableImages`. Creation throws for providers without the pair. Browser
roots instead support `createLiveImage` for canvas sources.

Copy the top-down straight RGBA bytes during `create`. Each pixel is four
bytes, with no row padding. Return a fresh source string distinct from other
assets and roots. Resolve it in `get` until release, even across ordinary
asset invalidations. Include live storage in `bytes`. Advance `revision` on
changes if provided. On release, stop returning the texture but keep already
submitted frames valid. The root ignores repeated or unknown releases.
Provider `dispose` must free remaining uploads when the root is destroyed.

### Procedural stroke masks

Use `rasterizeStrokeMask` for generated artwork, not SVG parsing. The
function returns white, straight RGBA rows; set `Image` tint to choose a color.
Choose device-pixel dimensions and reuse the uploaded source until the path or
size changes. This example assumes a portable root with pixel support.

```tsx
import { Image, rasterizeStrokeMask } from 'ludic-canvas/core';

const pixels = rasterizeStrokeMask(
  {
    width: 24,
    height: 12,
    strokes: [
      {
        curve: 'cubic',
        points: [
          [1, 10],
          [5, 0],
          [19, 0],
          [23, 10],
        ],
        width: 2,
      },
    ],
  },
  48,
  24,
);
const src = root.createImage(pixels, 48, 24);
root.render(<Image src={src} style={{ width: 24, height: 12, tint: '#38bdf8' }} />);
// Call root.releaseImage(src) after removing the image.
```

Paths have round caps and joins. Within one stroke overlapping segments
share coverage; separate strokes composite over each other. Thin strokes
attenuate alpha below one pixel. The logical box is centered and scaled
uniformly (`contain` by default, or `cover`); only the output edges clip it.
An optional `fadeEnd` in (0, 1] fades to transparent at that fraction of
the output height.

Keep output at or below 8192 pixels per axis and 4 million pixels total.
The generator allows 65,536 input points, 131,072 flattened segments,
and transformed coordinates and thickness up to 1,048,576 in magnitude.
It rejects work above 32 million scanline, sample and stroke-composition
visits, including the clipped bounding box of each stroke. Invalid input
or an exceeded budget throws rather than returning a partial image.

## Optional native image hooks

A host implementing `loadVector(surface, path, width, height, mask)` can serve
`vectors: { icon: { path: 'icon.svg', mask: true } }` from `createNativeUI`.
Supply a matching `assets.icon` raster fallback for hosts without the hook,
including the bundled proof host. Preloading does not choose a vector size.
Each paint requests each rounded device-pixel size once. Return `undefined`
while pending, then a texture with `cachedBytes` for the whole vector cache.
Manual roots must run another frame when ready. The host owns tile retirement
and must supply fallback artwork on errors. Mask tiles use image command
slot 16 set to -1 for tintable coverage instead of darkening.

With the optional `createImage` host hook, call
`const src = root.createImage(rgba, width, height)`, pass the returned source
to `Image`, and call `root.releaseImage(src)` after removing it. The host
copies top-down straight RGBA bytes and uses nearest-neighbor sampling.
Calls to create pixels on hosts without the hook throw. Releasing a source
twice is harmless; destroying the root releases any remaining pixel images.

## Native editing and accessibility boundary

AppKit owns editable text, selection, caret and undo. Yoga supplies the boxes and
Skia supplies decoration. The portable input layer owns controlled-value
synchronization, keyboard routing, modal focus policy and imperative handles.
Accepted prop echoes keep the native editor and selection; external replacements
clamp selection. Composition drafts and queued external resets have headless
contract coverage, but real OS IME qualification remains outstanding.

The macOS proof implements single-line/password and multiline editors, basic
font/size/color/alignment/insets, native clipboard menu commands, controlled
editing, keyboard activation, modal focus and an accessibility tree. It does not
yet provide full browser-editor parity: multiline placeholders, letter spacing,
line-height styling, keyboard/autofill hints, accessible error descriptions and
native-editor wheel chaining need dedicated follow-up. Use topmost forms;
arbitrary canvas/native-editor interleaving remains unsupported.

Accessibility elements and native actions are inspected during the smoke test.
That evidence is not a VoiceOver qualification. Real IME, assistive technology,
long sessions, device loss, app suspension/resume and GPU allocation reclamation
remain separate acquisition work. See the [verification record](PORTABILITY_RESULTS.md).

## Next ports

Keep one component API and add host implementations. The next useful milestone
is Android: exercise touch, keyboard/composition, accessibility and lifecycle
against these contracts before extending to iOS, Windows and Linux. Each port
needs its own window/surface integration, platform editors, accessibility bridge,
asset/package tools and device evidence. Skia/Hermes portability does not supply
those integrations automatically.

The embedding design was researched through DeepWiki for `facebook/hermes` and
`meta/hermes`, then checked against the pinned
[Hermes API](https://github.com/facebook/hermes/tree/26fbb82fad39d9d06901adb1d6d630dacc84c877/API)
and [Skia headers](https://github.com/google/skia/tree/607de4b035dcf7fdbaafb66c6cc04f22009ff4d4/include).
Generated examples were treated as leads: the actual pinned JSI, microtask and
Skia APIs determine the implementation.

### Headless timing and text composition

Pass a `ManualClock` from `ludic-canvas/core` as the second argument
`{ clock }` to `createHeadlessHost`. Advance it in milliseconds and call
`host.tick()` to run pending frame callbacks. An explicit tick time overrides
the clock for that tick. Partial key and pointer events receive the same
defaults as the native bridge; dispatch returns whether default handling was prevented.

Portable hosts can send a `composition` event to a focused custom control.
Its `onComposition` handler receives preedit text and a code-point selection,
not a synthetic key press. Provide `textCaret` in local coordinates for hosts
implementing `syncTextCaret`. The headless host records the transformed rectangle
as `host.textCaret`. This does not replace the browser's native editing controls.

### Retaining an unchanged portable frame

Set `retainFrame: true` on `createPortableUI` only when the host preserves the
last submitted pixels and its renderer supports command recording. The layout
backend must also opt into layout reuse (`canReuseLayout`). The native
bridge can make the same guarantee with `retainsFrame: true`. Ordinary portable
roots submit every frame. Browser roots never assume that a WebGL or WebGPU
swap chain preserves its contents.

Keep calling `frame()`. An unchanged root can return zero draw calls without
layout, submission or a new profile. Input, React changes, root settings, size
or scale changes, a pending scroll, motion, and resource changes wake it.
A custom scroll presentation must report movement through `moved()`; without
this signal the root continues drawing. A suspended root repaints on resume.

Image providers still receive `tick()` before the retention decision. To reuse
a frame that requested images, expose a finite `revision` and increment it on
readiness, pixel or resource changes, and eviction, including same-size updates.
Without that signal the root resubmits frames containing image requests.

After 1000 ms the root normally submits a fresh frame even when nothing changed.
A busy host can return true from `deferQuietPaint()` to postpone only this periodic
work. The root retries maintenance on each tick until the host is ready.

### Corner and edge treatments

WebGL 1, WebGL 2 and WebGPU support independent round or scooped corners on
backgrounds, vertical gradients and borders. For example, this tab has two
rounded corners and flares where it joins the panel below:

```tsx
<View
  style={{
    width: 120,
    height: 48,
    background: '#132638',
    borderColor: '#8bd8fc',
    borderRadius: 12,
    edges: {
      bottom: {
        start: { shape: 'flare', radius: 16 },
        end: { shape: 'flare', radius: 24 },
        border: false,
      },
    },
  }}
/>
```

Use `corners: { topLeft: { shape: 'scoop', radius: 12 } }` to cut into one
corner. Positive flares replace that corner; horizontal edges win a tie.
A flare reaches at most halfway along the perpendicular side. Flares extend
paint, not layout, child clipping, image masks, focus rings or hit regions.
Each treated fill or border uses one quad. An open edge skips its straight
stroke but keeps the arcs connecting adjacent stroked edges.

Portable renderers opt in with `RenderContext.surface`. Without it, the
painter uses the ordinary `borderRadius` and all four border sides. This
includes default recording renderers, version 1 and older version 2 hosts.

### Optional surface payloads

The macOS proof host advertises both `drawVersion: 2` and `surfaceVersion: 1`.
The native writer requires both values exactly. To record or submit the same
payloads with another version 2 renderer, pass
`{ version: 2, surfaceTreatments: true }` to the writer **only** when its
consumer understands this extension. Capability negotiation adds no parameters
to `submit`. A renderer that can expand retained layers need not support these
shapes.

The 24-float stride, base fields and opcodes stay unchanged. For treated
backgrounds and borders, a seven-float payload starts at record index 11 for
`Rect` and `Ring`, or 14 for `Gradient`, counting the opcode as index 0:

- A zero header means ordinary drawing. Otherwise bit 12 is set. Bits 0–7
  encode the four corners using two bits each (0 round, 1 scoop, 2 horizontal
  flare, 3 vertical flare). Bits 8–11 suppress the top, right, bottom and
  left straight strokes respectively.
- Four radii in device pixels, in top-left, top-right, bottom-left,
  bottom-right order.
- Horizontal and vertical padding: the larger overhang on each axis, excluding
  the shader's antialiasing pixel. These bounds include the stroke at open joins.

Both decoders validate the payload before retaining a version 2 frame. Version
1 ignores these slots. A layer retains its shape payload independently of
placement; changing one end requires fresh content. The Skia renderer uses
local coordinates, so parent clips, transforms and group opacity still apply.

The native raster tests cover the Skia runtime shader on a CPU surface.
They do not qualify Metal output, AppKit presentation or GPU timings. The
separate GUI host contract checks bridge negotiation and submission in a
logged-in macOS session.

### Inner lighting

On WebGL 1, WebGL 2 and WebGPU, `innerGlow` tints the painted surface above
its background but below the border, fill and children. Set `color`, positive
`sigma` and either `x` and `y` in local points or `followPointer: true`.
The latter tracks the root's primary pointer directly, without claiming input.
The optional `floor` is a fraction of peak opacity (0–1); it also determines
the light left after the pointer exits. Plain rounded boxes can feather the
tint with `edgeFade` in points. Independent corners and flares use the surface
mask without feathering.

Automatic scrolling keeps regions containing pointer-following lights on
the canvas. Explicit native scrolling rejects them. Renderers may implement
`RenderContext.innerGlow` independently of the native surface protocol.
The recording and native Skia adapters omit this decoration and keep the
background, border and hit geometry. No draw command or ABI change is required.

### Frosted backdrops

Set `style={{ backdropBlur: 6, background: '#ffffff40' }}` to soften earlier
pixels on the same canvas. The radius is in local points. A pane composites
the blurred premultiplied pixels through its corner and flare mask, then
paints its normal background and children. An opaque fill hides the effect.
This does not blur the DOM, capture a shared engine context or replace the
destination alpha as a CSS filter might.

On root-owned WebGL and WebGPU canvases each pane splits the batch and copies
its sampling area into one root-local scratch texture. The shader approximates
a Gaussian with a fixed grid of 7 × 7 bilinear samples reaching two radii.
Large radii can show discrete steps. The texture matches the backing canvas
and is reused between frames; its budget is separate from the image cache.
Above 64 MiB of scratch storage or the device texture-size limit the effect
is omitted. Recording, native Skia and shared WebGL renderers also omit it
without changing fill or border commands.

Browser automatic scroll presentation falls back to canvas for a region
containing a pane or sampled by a later pane, even when their layout boxes
do not intersect. Explicit native scroll mode rejects these arrangements.

### Paint clipping

The shared painter tests draw bounds against inherited clips. It checks
glyphs and their shadows separately, including ink outside the layout box.
Glow and focus outlines use their expanded bounds. This reduces submissions
without changing layout, keyboard traversal, image requests or transition
sampling. A clipped parent is not in itself proof that its children are
invisible: an overflowing child may reach back into the viewport.

### Portable focus requests

`createPortableUI` and `createNativeUI` return a `PortableUIRoot`. Call
`focus(id)` or `focusWithin(id)` after scheduling a render. A true result means
the host accepted focus immediately. If the control is missing, a false result
can mean a request is waiting for up to three paints. Replace it with a newer
request or use `cancelFocus(id)` to drop just that request. A primary press,
a host blur or suspension also stops waiting. A failed virtual-row focus
promise does not leave a retry behind.

Mark a container with `focusScope` to remember its last focused descendant.
Otherwise `focusWithin` prefers an eligible text field or collection item in
the tab order, then another tab stop. `autoFocus` applies once on the first
eligible paint. A waiting request that resolves then takes precedence. A scroll
area may reveal an offscreen control, but a fixed clip cannot receive focus on
behalf of an unreachable control. Hosts receive logical roles through
`syncSemantics`; a `presentation` backdrop can respond to its hotkey without
being a tab stop or an announced control.

`focused()` captures the control and its ancestor IDs. In a press handler use
`focusedBeforePress()` to capture the focus from before the primary press.
A snapshot exposes `id`, `none`, `within(id)` and `restore()`. Restoration targets
the same mounted control, not a new control that reuses its name. These focus
extensions apply to portable hosts, not browser-managed DOM focus. Headless
tests exercise routing and semantic records, not assistive technology.

## Text runs and batches

Use `ui.measureText(text, style)` for unwrapped width, height and a caret
offset for each UTF-16 boundary. Atlas roots include trailing spaces; reuse results
for unchanged strings. A portable root can instead supply a `nativeText`
provider with `shape`, `carets`, `range` and `release`, paired with a renderer
that supports `textRun`. The native entry accepts `nativeText: true` only
when the bridge advertises text version 1 or 2, provides all four methods
and has a renderer supporting opcode 8.
Independently of shaping, a host can receive focused caret changes via
`textCaret(surface, x, y, width, height)` in logical surface coordinates.
A call with only the surface clears the caret. The macOS view converts
custom caret rectangles to screen points for range queries; AppKit still
owns text input and composition for the native editors.

The macOS proof host defaults to the atlas path. Pass `nativeText: true`
to `createNativeUI` to shape with Core Text instead. Skia or the compositor then
draws the positioned glyphs. Use installed font names or leave the family empty
for the system font. Font metrics and wrapping can differ from atlas
text. The native path supports line limits, emphasis, shadow and selection;
use plain text without uppercase transformation or rich markup for selection.
A surrogate pair's internal caret shares its start. Selection rectangles
span the two caret positions on each affected line, not disjoint visual runs
inside a mixed-direction line.

A host must retain submitted
runs until the frames that reference them have finished. Replay a range only
while its native runs remain live. Movable replay translates each run's origin
in device pixels, leaving the host ID and draw scale intact.

A native text node shares a matching measurement with its painted run. Later
width probes cannot evict that run while command replay still needs it.
`reusePaint` borrows only the live paint slot and never a measurement-only
run. A native selection uses UTF-16 offsets into plain, unwrapped
text. Keep rich markup and uppercase transformation off for that text.
Native spans require `shapeSpans` and `textFragment`. The bridge advertises
`textVersion: 2` with `shapeTextSpans` and draw version 2. Shape one paragraph
with sorted UTF-16 ranges. The first unit of a composed character sets its
style. Return visual fragments in draw order, including unstyled gaps (span
index −1). All fragments share one handle, line breaks and selection geometry.
The painter uses their bounds for backgrounds and decorations. Older hosts
still support plain text and reject spans.

On a shaping host, pass a dedicated `TextBatchHandle` to each `TextBatch`
from the core entry. Give the node an explicit size, then call
`handle.set({ rects, texts })` to replace its rows without rendering React
again. Rectangles draw first. Identical text shares one shaped run per
batch and style. The batch does not create a semantic control for each row.
