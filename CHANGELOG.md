# ludic-canvas

## 0.21.1

### Patch Changes

- 8491308: Load every WebAssembly module through one loader. The page and the compositor's worker download slightly less JavaScript, because the page no longer carries system calls that the layout module never made.

## 0.21.0

### Minor Changes

- b64fc5a: `TextInput` and `TextArea` are drawn on the canvas, with their text, placeholder, caret and selection. Before, each field had a DOM element above the canvas that drew them. Fields now clip, fade, move and stack like everything else, show up in canvas captures, and mounting one creates no element. One invisible input per root, made when a field is first focused, receives the typing, so the platform's keyboard, input methods, clipboard and undo still work.

  Undo covers the field that was typed in last; typing in another field starts a new history. `error` no longer reaches screen readers in a browser. Tests that looked up a field's element can dispatch `ludic-controls` to the canvas, which now also tells each field's `value`, `readOnly`, `selection` and `scroll`.

- 67a1eb5: The C++ compositor draws `backdropBlur` and `innerGlow`, in browsers with `createUI({ compositor: true })` and in native hosts that use it. Before, it left them out with a warning.
- 77ffa05: Support `createNativeUI({ nativeText: true })` on native hosts that draw with the C++ compositor. The macOS host shapes text with Core Text, as the Skia host does.
- 598adaa: With the `compositor` option, panels and scroll regions that contain text fields now keep moving while the page is busy. The canvas draws the fields, so the worker moves them with the pixels around them. Typing, composition, the clipboard and focus continue during the motion.
- ee19c5c: Run native applications on Linux. The experimental host draws with the C++ compositor in a GTK 4 window, and has platform text fields and accessibility. Build it from the repository with `npm run native:build:desktop`.
- e6f4b74: Support native hosts that draw with the C++ compositor on a thread of its own. `createNativeUI` uses it where the host's bridge has `compositorVersion` 1: the window then scrolls regions by itself, and text fields move together with the picture. The host that draws with Skia stays the default and works as before.
- 9418dfc: Add `Select`, a controlled choice among options. The canvas draws it closed, and a press opens the picker of the platform: a menu on a desktop, a wheel or sheet on a phone. Keys work as in the platform's own select.
- 352a787: With the `compositor` option, `scrollMode: 'auto'` and `'native'` now let the browser scroll regions over tiles that the worker draws, also while the page is busy. Text fields scroll with them. `'native'` was refused before, and `'auto'` meant canvas scrolling. Without `scrollMode`, regions still scroll in the canvas. Tiles use the whole `nativeScrollBudgetBytes`, most of it in the direction of the scroll, and several regions share it; where none is ready yet, the background of the region shows.
- 3fe0e0b: Run native applications on Windows. The experimental host draws with the C++ compositor, and has the system's text fields and accessibility. Build it from the repository with `npm run native:angle` and `npm run native:build:desktop`.

### Patch Changes

- 1737540: `smoothScrollSteps` also eases the notches of a mouse wheel in browsers that report them in pixels, such as Chrome, Edge and Safari. They jumped before. Trackpads still move with the fingers.
- 3f37b20: Remove the code that moved text field elements with their layers, which nothing used since the canvas draws fields. The compositor's worker checks less on every frame.
- 33218f7: A root no longer draws frames while a scroll thumb only waits to fade. It rests for that half second and asks for a frame when the fade starts.

## 0.20.0

### Minor Changes

- 876fa76: Controls no longer have invisible DOM buttons. The canvas itself takes the page's focus as one Tab stop, and Tab moves through its painted controls inside it. Scrolling, resizing and mounting no longer create or move elements, which took most of their script time.

  **Screen readers can no longer see controls, groups or announced text in a browser.** Accessibility support will be designed again separately. The native host keeps its accessibility tree.

  Tests that looked up those buttons can ask the canvas instead: dispatch a `ludic-controls` event whose `detail` is an empty array, and it is filled with each painted control's role, label, state and box. Links still navigate, also with modifier keys and the middle button, but have no context menu or address preview.

- 110d1d9: An interface that is not changing now costs nothing: the automatic loop draws only when something changed, instead of every frame. Roots that share a game's `context` still draw every frame. After writing new values into a `RectBatch` in place, call `ui.frames.request()`. An application that calls `frame()` only when `ui.frames` asks should also call it after moving the canvas without resizing it.

  Regions now scroll on the canvas by default and coast after a touch drag. Set `scrollMode: 'auto'` on `createUI` or a region for the earlier behavior, where the browser scrolls copied canvas tiles, and `touchMomentum={false}` to stop where the finger lifts.

## 0.19.0

### Minor Changes

- 8def0e4: Let several roots share one WebGL context. `createUIHost()` returns a host that owns the context, shaders, font textures, compiled layout module and frame loop; pass it to each root as `createUI({ canvas, host, name })`. Browsers drop contexts beyond about 16, so pages with more roots no longer lose canvases. Each root keeps its own canvas, input, focus, accessibility and errors. `onSlowFrame` reports a slow root by name. Without a host, nothing changes.

### Patch Changes

- 46fb8ed: Return focus to the button that opened a dialog when VoiceOver pressed it in Safari. VoiceOver focuses a button and then clicks the mouse on it, so the click moved focus to the canvas, and closing the dialog left the reader's place behind. Clicking a button that did not have focus still returns focus to the canvas.

## 0.18.1

### Patch Changes

- ec55958: Draw large borders without shading their empty middle. A border around a big panel used to cost the GPU as much as filling the panel. Borders on whole pixels look the same; antialiasing at fractional positions can change by about 1%. This applies to the WebGL renderer.

## 0.18.0

### Minor Changes

- 4785391: Add an experimental `compositor` option to `createUI`. It draws in a worker, where layers that animate opacity, position, scale or rotation keep moving while the page is busy. It is off by default. A worker that fails is replaced once, and then the page draws. `rendererInfo` reports whether it runs, and why if it does not. Backdrop blur and inner glow are not drawn there yet.
- e537e90: With the `compositor` option, a touch coast, a smooth scroll step and the spring back from an end keep moving while the
  page is busy. Input takes the content from where it shows. A region with a text field in it, a region with native
  scrolling and a region with rows that are leaving scroll on the page, as before.

## 0.17.0

### Minor Changes

- 505df85: Expose headings with levels and links with browser navigation from canvas views. Native hosts need semantic packet version 2.
- 322d4da: Support styled ranges in one native text paragraph on hosts with text and draw version 2.

### Patch Changes

- c4df715: `layout.wasm` no longer contains text formatting code or imports WASI functions. It is 5 KB smaller and is now rebuilt and compared in CI.
- 6b87f03: Reject multi-face lists, bidi controls and scripts outside Latin, Common and Inherited in the experimental single-face shaper instead of silently accepting unsupported text.

## 0.16.0

### Minor Changes

- a046d1d: Frames that change little cost less:

  - Rows with text, images and clips are copied while they scroll by whole device pixels, and unchanged content inside layers is copied when a sibling changes.
  - Scroll regions at rest, and everything around a natively scrolled region, are copied. A moving pointer repaints only the glows that follow it.
  - Native text, text batches and lines outside their clip are not drawn.
  - Native hosts can implement `readChangedLayouts` in their layout binding to report only the boxes that moved. The bundled host does.
  - Settled styles and unchanged layers allocate less on each frame.

  Scroll snapshots have `region` while a host scrolls the region natively: the id the host received with its geometry.

  Commands submitted with unchanged layers now reuse a buffer, as other submissions did already. A renderer that keeps them past the next frame must copy them.

- acad7db: Add createDocument for storing UTF-8 rows, reading text on demand and mapping byte positions across edits.
- dc41e37: Add DocText, which shows a row of a document and does not render again for edits to other rows.
- c55a1a8: Add VirtualFlow and createVirtualFlowHandle for vertical reading lists with Yoga-measured rows, stable-key anchoring and measured jumps. VirtualList remains a fixed-height listbox. Automatic reveals preserve a viewport covered by a tall row, respect live native offsets and yield to later pixel commands. Dragging stays aligned when the collection shrinks.

### Patch Changes

- 381bea3: Reduce the memory used by plain views.

## 0.15.0

### Minor Changes

- 398b7fa: Add `ui.frames` to browser roots created with `autoStart: false`. `subscribe()` reports when the next frame would differ from the last one, so an application can stop drawing while nothing changes. `request()` asks for a frame after a change the root cannot see.

  Content outside its scroll region or clip is no longer walked on each frame, so scrolling a long page costs about as much as drawing the visible part of it.

- dbca699: Add `scrollAxis="horizontal"` to `ScrollArea` and scrolling Views. A horizontal region scrolls with the wheel, touch, keyboard and focus, also inside a vertical region. Scroll snapshots now include `axis` and `contentWidth`.
- feaffc7: Add `spans` to atlas `Text`. A span restyles a range of the text with its own color, face, size, spacing, weight, decoration or background, while the whole paragraph shares one set of line breaks, one baseline and one selection.

  `textWrap: 'normal'` now breaks around em dashes and after en dashes. It no longer breaks after a hyphen that starts a word or comes before a digit, so options and negative numbers stay whole.

### Patch Changes

- dadf2d9: New projects from `ludic-canvas init` use Vite 8.3.8, which fixes a critical vulnerability in development servers exposed to a network (GHSA-p4f5-76q4-ffq7). Update `vite` to 8.3.8 or later in existing projects.
- 398b7fa: Rebuild the optional Wasm commit mirror with direct member initialization in its spring sampler. Results are unchanged.

## 0.14.0

### Minor Changes

- e298290: Send native accessibility and editor updates as binary field changes rather than complete JSON snapshots. Rebuild the experimental native host and its bundle together.
- 8c8fbc4: Expose an experimental single-face LTR shaping provider under ludic-canvas/shaping. Install the optional harfbuzzjs peer to use it. The default atlas renderer is unchanged.

### Patch Changes

- ec2820a: Check module exports and native messages at their boundaries. A layout or engine module with a missing or mismatched export is rejected when it loads, and a failed copy, list focus or scroll animation is reported instead of being dropped.
- 58151cf: Deliver native macOS input directly to Hermes without serializing events to JSON. Preserve editor UTF-16 code units and the existing synchronous cancellation result.
- 1dd0e30: Ignore late host scroll writes after a region detaches, even when the same node has already reattached.

## 0.13.0

### Minor Changes

- 0e0177b: Add an opt-in, single-threaded Wasm commit mirror for portable roots. Default entry points continue to use TypeScript without loading the optional reactor.
- ccd02f1: Delegate eligible style transitions to retained layer hosts, with release on matching lifecycle events and local sampling on other surfaces.
- b8b0bc5: Expose root-local renderer features and fallback reasons. Automatic selection no longer silently retries WebGL after operational WebGPU failures.
- d8974dc: Keep application motion canvases local unless they provide a recovery callback. Pass a container to let the compositor manage its own canvas and replace it after worker failure.
- d19d3aa: Let canvas scroll regions ease accumulated keyboard and discrete wheel steps without smoothing continuous or host-owned gestures.
- 27cc64f: Route component-owned animated values, derived expressions and scroll links to capable host compositors while retaining local playback on other renderers.

### Patch Changes

- 280623e: Invalidate retained label lookups when replacing a font atlas, including a replacement with the same dimensions.
- b8e26ff: Let Escape dismiss the active dialog when the canvas has focus. Keep hidden native fields in DOM order so hiding one field does not reset its sibling's editing history.
- 65349e4: Suspend motion scenes while their document is hidden, restore focus without scrolling after surface recovery, and ignore obsolete resize acknowledgements.
- 8c4656e: Allow nested virtual lists to settle before painting. Preserve scroll positions and queued commands across display-hidden layouts, and discard commands when a scroll area unmounts before its first frame.
- b23b848: Reuse WebGPU frame uniform staging storage within each renderer.

## 0.12.0

### Minor Changes

- e6e4e69: Let compatible layer players animate phase-aligned decorative effects and indeterminate progress without continuous painter submissions.
- d26c982: Animate local layout changes with the move prop, including interrupted spring velocity, while respecting reduced motion and viewport resizing.
- 9fa2859: Add exit transitions and composable presence helpers. Removed content leaves layout and interaction immediately, and a matching React element can return from its last painted pose.
- 0129b2a: Allow retained presenters to sample hover, press and focus colors between submissions and return completion reports to the owning root.
- c192553: Opt into bounded touch momentum for canvas scroll regions with nested edge handoff and live reduced-motion cancellation.
- fe0eb00: Let virtual lists define entry, exit and layout moves per mounted row.

### Patch Changes

- a7e43d7: Hand off isolated hover and press fades to retained presenters while preserving local hit testing and group opacity for overlapping paint.

## 0.11.0

### Minor Changes

- ad11947: Add interruptible animated values, derived expressions and a host command adapter to the motion entry point.
- 814769d: Animate synchronous state changes with withAnimation. Explicit transitions on each node take precedence by property.
- 9d0e446: Add opt-in atlas text wrapping policies, discretionary breaks and punctuation-aware line layout while preserving default wrapping.
- 37a047a: Coordinate mounted primitives on a root timeline with state-driven or imperative playback, labelled seeks, staggered groups and automatic cancellation.
- 106fa67: Opt into Core Text shaping, UTF-16 caret metrics and retained text drawing on the macOS proof host. The atlas path remains the default.
- 105f266: Add an opt-in WebGPU renderer for dedicated browser canvases with instanced primitives, live images and automatic shader precision selection.
- 17c1bf9: Read the current device pixels per logical point through ui.deviceScale, including before a resize frame.
- b539774: Add elastic trackpad scrolling to canvas regions with an elasticScroll root option. Leave pinch zoom to the browser.
- 7f6fce8: Observe per-root paint, submission, input and scroll-region measurements independently of frame profiles, with optional React render samples.
  Inspect memo cache counts per root without exposing object contents or installing global hooks.
- f2a074a: Bind component-owned animated values and derived expressions to opacity, translation and scale without re-rendering React on every frame.
- 3a21ea5: Add masked backdrop blur to root-owned WebGL and WebGPU canvases.
- e2be437: Shift a glow vertically with glow.offsetY while preserving layout, clipping, and scroll-tile damage tracking.
- 6c2709f: Allow automatic renderer selection to prefer WebGPU for dedicated canvas scrolling, retaining WebGL fallbacks.
- e44c550: Add a manual frame clock, shared native and headless event defaults, and portable composition and caret reporting.
- 0e36b5c: Negotiate retained layer animation transactions and sample transforms, content patches and lifecycle events on the portable host clock.
- 4aca97b: Drive timeline targets on capable portable layer hosts, retaining local playback on other surfaces and when layer units change.
- 1d99665: Submit timeline commands alongside retained layers and sample them on an independent portable host clock.
- 31e950d: Send animated-value commands independently of retained frames and bind layer channels to host-clock values, expressions and scroll offsets.
- 05036ee: Add Gaussian inner lighting with fixed or pointer-following centers on WebGL and WebGPU.
- 00635ea: Expose a root-local keyboard inset estimate and reveal focused fields when the visual viewport shrinks.
- 75b7064: Add opt-in version 2 drawing commands and a retained layer decoder to the portable core. Keep version 1 and the original native submission signature by default.
- 3ca054e: Promote animated primitives on retained renderers, reuse transformed local display lists and hit-test rotated controls at their submitted positions.
- 25537f2: Add an optional linear glow profile for elliptical fades on WebGL, WebGPU and native Skia.
- 191c99a: Support live canvas textures in browser roots with useLiveImage and createLiveImage.
- 091018b: Follow browser and portable host motion changes, and let each root update its timing preset with setMotion. Keep explicit reduced-motion overrides and stop active transitions at zero animation scale.
- ee3d0cb: Use `scrollContent` to place a window of rows inside a larger logical scroll extent without losing layout precision. Automatic presentation uses canvas for these windows.
- 35c497a: Set `maxBackingDimension` on a managed browser canvas to cap the longer edge in device pixels while keeping layout and input in CSS pixels.
- 1204a5d: Expose VelocityTracker through the motion entry point and re-export the motion API from core and native.
- b233ae3: Add a renderer-independent motion entry point for sampling animations and timelines.
- eca6f83: Add optional nativeElasticScroll for clipped stretch and release on browser-native scroll regions. Browser overscroll remains the default.
- 062668d: Support optional native bridge hooks for size-specific vector tiles and root-owned RGBA images. Existing hosts can keep using bundled raster assets.
- d253dde: Enable retained drawing layers on the macOS Skia proof host, preserving the original six-argument submission path.
- cda59e5: Let native hosts own vertical scrolling while the portable painter draws content. Preserve custom horizontal wheel handling and separate elastic offsets from logical scrolling.
- 3f330c1: Limit native scroll repaints to changed tiles and expose scroll diagnostics.
- 7298c43: Negotiate optional surface treatments independently of retained layers. Opted-in command renderers preserve corner, flare and open border data for the native Skia renderer.
- b5849b9: Add NavigationSplitView with draggable and keyboard-accessible sidebar resizing, trailing placement and a stacked layout.
- a576dec: Add `PanGlide` for two-axis pan momentum driven by the application's frame clock, with bounded release velocity and reduced-motion cancellation.
- f251b57: Expose held modifiers and release velocity on pointer events. Inherit control cursors through hover children and support text and resize cursors.
- 1bea754: Add cancellable portable focus requests, remembered focus scopes, press restoration and nested scroll reveal. Support additional portable semantic roles and presentation-only hotkey targets.
- d91b797: Let portable roots create and release RGBA image sources through optional image provider hooks. Retained frames update when sources change.
- 086b21f: Measure unwrapped text and UTF-16 caret stops on a root. Portable hosts can supply native shaping for Text, selections and imperative TextBatch rows.
- 4e0a539: Add progress bars and rings to View, with independent determinate values, indeterminate motion and a shared progress transition option.
- 2cfe71a: Use motion specs or individual property maps for painted transitions. Retarget ongoing springs using their current velocity.
- 037b9d6: Draw dense colored rectangles from packed columns in one RectBatch node, with clipping, rounded corners and palette updates.
- 3244d80: Allow portable renderers to replay or translate draw ranges from the previous frame while rebuilding texture references.
- a4a7e26: Add opt-in retained View placement on layer-capable renderers. Portable hosts can report presented transforms for pointer, wheel, touch and semantic geometry.
- 8b85936: Let portable recording hosts opt into retaining unchanged frames. Poll image and scroll changes and allow busy hosts to postpone periodic maintenance.
- 38f54b7: Add opt-in reusePaint for layout-only View cells and plain atlas Text labels while preserving live clipping, interaction, selection and child order.
- 115bd97: Opt into focusable keyboard scrolling on vertical regions across canvas, browser-native and portable hosts.
- fcd4c0b: Set the first scroll position from the measured viewport with `initialScrollOffset`. Explicit commands take priority, and consecutive virtual row reveals now compose before the next frame.
- dc51601: Make the canvas scroll indicator draggable. Reveal it on scroll, keep it visible during hover or drag, and release its hit area after it fades.
- 3508c02: Bind scroll offsets to an animated value for scroll-linked transformations and opacity without a React render per scroll.
- 6825cfa: Add root-local browser selection for rendered Text, including directional dragging, word and paragraph selection, Shift-click extension, select-all, plain-text copying, scroll-edge dragging and touch long-press endpoints. Add inherited userSelect policies while preserving native editor selection and existing atlas typography limits.
- ae25f3c: Expose browser text selection controls for reading, selecting, clearing and copying the current root's text.
- 84a3f52: Match text selection colors and touch controls to the browser platform while preserving per-root overrides.
- 28f22f2: Opt into device-pixel alignment for flat RectBatch fills with pixelSnap, keeping narrow dividers visible inside the batch.
- 8af4b5a: Generate tintable RGBA stroke masks from polylines and cubic curves for portable image uploads and browser canvas sources.
- 033b0bd: Reuse stable portable paint ranges on recording renderers and report walkedNodes separately from paintedNodes in frame profiles.
- f52c85c: Support round and scooped corners, flared edge ends and open borders in WebGL and WebGPU. Portable renderers may opt in or use the existing rounded rectangle fallback.
- 225bddd: Add a bounded browser system-font mask for tintable live images when a paragraph exceeds atlas coverage.
- 71a52f0: Expose a root-local tooltip store with hovered text and logical geometry for application-rendered hints.
- 009a0f3: VirtualList can retain its overscan window and look up stable keys lazily. Full key validation remains the default.
- 4ddb1ae: Expose actual row focus as `state.focused` in VirtualList render and style callbacks, separately from selection and the tab stop.
- 5a39ae3: Allow controlled multi-selection and row key handlers in VirtualList.
- a2d75f3: Support WebGL 2 and automatic fallback to WebGL 1 with per-context vertex array dispatch. Keep the existing WebGL 1 default.
- b2a6c4a: Expose direct and momentum phases on wheel callbacks. Forward native trackpad phases and report none when the host supplies no phase.
- 9c810d6: Run retained rectangle animations on a dedicated canvas with timeline controls, automatic worker negotiation and a local fallback.

### Patch Changes

- b320bd2: Avoid submitting fully clipped decorations, images and glyphs without dropping offscreen interaction state or overflowing descendants.
- 0ac5666: Cull clipped paint inside settled placement layers on version 2 renderers. Drop empty offscreen layers while preserving visible overflow, moving descendants and focus navigation.
- adb8ab2: Offer Select all on unselected canvas text and reserve touch menus for long presses.
- 035481b: Align breathing, pulsing glows and signed dashes with progress timing and let retained surfaces rest when decorations stop.
- 43a60b0: Reuse Yoga layout and skip box readback on stable frames, paint-only updates and scrolling that does not change the mounted window. Frame profiles now report zero layout passes when boxes were reused.
- 6e31e6e: Reduce vertex uploads for dense RectBatch runs using WebGL 2 instancing or WebGL 1 with instancing and private vertex arrays. Smaller runs and unsupported contexts retain indexed drawing.
- c6b7b5a: Skip unchanged layout rows on stable trees with Yoga WASM. Existing bulk-only layout backends remain supported.
- 36218fe: Skip unchanged accessibility snapshots on the native bridge while preserving controlled editor reconciliation.
- 9156621: Honor reduced motion when scrolling canvas regions. Cancel active edge bounce and clamp new wheel input without changing native scrolling.
- 8c8730f: Allow plain native Text labels to reuse the current paint run with reusePaint. Recheck provider ownership and shaping inputs without retaining extra native handles.
- 43a600d: Include positive trailing margins in the scroll range of in-flow children without clipping content for negative margins.
- 7c90121: Settle scroll commands from synchronous subscribers before paint, even without a React commit. Bound layout and notification work separately so a final stable snapshot can complete the frame.
- ae8afaa: Keep touch selection handles aligned with native scrolling text and preserve the selected range when releasing a long press.
- 5392fa9: Show selected line breaks and blank lines in canvas text, including native scroll tiles.
- f8631a6: Sample hover, press and focus on the frame clock, respect the platform animation scale and blend interaction colors over the transitioning base.
- f598519: Keep small text fields at their requested visual size while using a focus-safe internal font size on touch screens.
- a4adc09: Toggle the selection menu by tapping selected text. Hide it during scrolling and handle drags and restore it once both handles settle in view.
- 8bee8d7: Respect both caret positions when double-clicking a space between words in Chromium and desktop Safari.

## 0.10.3

### Patch Changes

- 58caac9: Keep root-owned native scroll and editor surfaces above their canvas when its CSS
  z-index changes. This fixes obscured Collection dialog contents and regional
  archive rows in Kestrel Survey.

## 0.10.2

### Patch Changes

- 5bc4607: Keep retained main-view vertices separate from native scroll tile viewports. Evict older viewport entries within the existing shared memory budget. Preserve reusable subsets of oversized frames and stream their overflow without repeatedly scanning protected batches.

## 0.10.1

### Patch Changes

- 2db1348: Cache vector-image capability limits per context, retain unchanged UI vertex buffers within a fixed memory budget, and reuse text-style lookup keys. Refresh caches after invalidation and release retained resources with their root.

## 0.10.0

### Minor Changes

- f7e7347: Use browser-native scrolling automatically for supported ScrollArea and VirtualList surfaces. Native momentum moves bounded canvas tiles through the browser compositor while React state, Yoga geometry, resources and application frames remain root-owned.

  Add auto/canvas/native scroll presentation controls, native-mode observation on scroll snapshots, and per-frame native tile/copy diagnostics. Preserve canvas rendering for shared WebGL contexts, native editors, nested/clipped or overlapping content, custom gestures, unlabeled pressables, and surfaces outside native resource or browser extent limits.

  Keep hover-only targets without a native event surface on canvas presentation so their callbacks and styling remain functional; labeled native buttons retain hover support.

  Retain canvas presentation for blocking descendants so covered controls cannot receive clicks through overlays.

  Repaint native tiles when viewport height changes so percentage-sized descendants stay aligned with their native controls.

  Capture the final settled animation state after delayed application frames, then resume reusing static tiles.

  Synchronize browser extents before programmatic/focus/anchor commands, retain native DOM activation and keyboard semantics, and extend fixed-height virtual windows to cover the prepared raster range. Native scrolling does not create another React root, WebGL context, animation loop or font cache.

### Patch Changes

- f7e7347: Keep native control mirrors aligned with Yoga when document button rules set minimum/maximum sizes or transforms. Reset geometry constraints on root-owned invisible buttons, including controls inside native scroll tiles.

  Preserve decoded SVG source dimensions separately from quantized raster texture sizes. Image contain/cover fitting now retains the source aspect ratio across resize and DPR changes; fill remains an explicit stretch. Portable image providers can supply optional logical dimensions while texture sizes and byte accounting remain physical.

  Document stable-identifier SVG replacement with an asset resolver and invalidateImages, with pixel and texture-storage regressions for replacement and teardown.

## 0.9.0

### Minor Changes

- e7cc645: Extract platform-independent layout, drawing, input and host contracts into `ludic-canvas/core`. Add a command renderer and headless host, and an experimental `ludic-canvas/native` entry point for the repository's Hermes/Yoga/Skia macOS proof. Existing browser applications keep the WebGL and DOM editor adapters.

  Preserve owned-resource cleanup when portable scheduling fails, restore native canvas state after rejected commands, and report native callback/startup errors without allowing JavaScript exceptions to outlive Hermes.

  Reconcile native password-field type changes while preserving controlled values and selection, and restore portable keyboard focus when a macOS window becomes key again.

## 0.8.0

### Minor Changes

- 59d1ba8: Add bubbling `onWheel` callbacks and the `UIWheelEvent` type to primitives and native text fields. Wheel input follows the frontmost input surface and its ancestors, so controls and blocking panels prevent wheel input from reaching unrelated surfaces behind them. Built-in nested scrolling and native textarea scrolling remain default actions that callbacks can cancel.

  Add `UIRoot.isPointerOverUI({ clientX, clientY })` for application-owned camera and world input. The query uses painted, clipped geometry and respects disabled controls, pointer-event exclusions, modal isolation and root lifecycle without depending on hover state.

## 0.7.0

### Minor Changes

- 941a337: Add controlled TextInput and TextArea components using persistent root-local native editors over Yoga/WebGL field boxes. Include native selection and editing, composition-aware controlled values, focus/select/blur handles, accessible errors, modal focus and rectangular clipping. Use fields in topmost forms/dialogs; native font rendering is separate from atlas text. Physical keyboard/IME, phone and assistive-technology qualification remain separate from automated browser contracts.

## 0.6.0

### Minor Changes

- 3f20481: Add opt-in per-root frame profiling with stage timings and mounted, painted and submitted geometry counts. The performance lab can retain raw profiles without changing the default measurement mode.
- 1d8cce4: Add independent typed scroll handles, cached immutable viewport/offset snapshots, subscriptions and coalesced onScroll notifications. Wheel, touch, focus reveal and programmatic commands use the same laid-out extent.
- ce0609f: Add fixed-height VirtualList collections with stable keys, overscan, padding, bounded mounted rows and typed scrolling. Settle scroll-driven React window commits before painting in the existing application frame, with separate profiling for this work.
- 5fdcab0: Add logical virtual-list focus, keyboard/gamepad navigation, controlled selection, prefix search and listbox position semantics. Preserve focus and viewport anchors across data changes, retain pointer targets through scrolling, cancel pending work on teardown and preserve focus when accessibility mirrors reorder.

## 0.5.0

### Minor Changes

- 7bac124: Add ordered `fontFamily` fallback chains, atlas pair kerning and `fontKerning: 'none'`.
  Measurement, wrapping, ellipsis and glyph painting share the selected face and
  baseline metrics. Opt into bounded root-local missing-glyph reports with
  `onFontDiagnostic`. The offline font compiler now extracts legacy kern-table pairs;
  GPOS, bidi and complex-script shaping remain outside this release.

  Add documented browser performance workloads with raw JSON evidence, explicit
  budgets, source/environment metadata and separate CPU submission, commit latency
  and frame-interval measurements. Physical mobile and assistive-technology
  qualification remain separate from automated correctness tests.

### Patch Changes

- 15c3722: Preserve legacy kerning for all requested Unicode aliases of each source glyph,
  including space and non-breaking space. Bound the expanded pair count before
  writing output, and merge complete pairs into the generated atlas metrics.

## 0.4.0

### Minor Changes

- d7b500f: Add unstyled, controlled Button, Switch, Slider, Tab, Tabs, Dialog and ScrollArea components, plus a root-scoped useUIRoot hook. Tabs support roving focus and disabled-item skipping; sliders support pointer cancellation, snapping and keyboard adjustment. Named dialog, tab-list and scroll-region semantics are mirrored into the accessibility surface. Nested dialogs now restore each scope's own trigger when closed.

  Add `ludic-canvas init [directory] --template canvas2d|three`. Each starter includes a licensed font, automatic atlas generation, application-owned simulation/frame loop, responsive sizing and resource teardown. The initializer preserves existing projects and does not install dependencies automatically.

## 0.3.2

### Patch Changes

- 30b3bf0: Reject the reserved font name font-atlas-manifest, including case variants, before generating files. This prevents font metrics from being overwritten by the cache manifest. The configuration schema now documents and rejects the same reserved name.

## 0.3.1

### Patch Changes

- 7310361: Move focus into an animated modal when its first enabled control becomes visible after the initial frame. Preserve deliberate focus changes outside the root while waiting for the enter animation.

## 0.3.0

### Minor Changes

- 5087564: Harden browser rendering and resource ownership with context-loss recovery, abortable initialization, bounded assets, validated font metrics and corrected shared-context alpha/VAO handling. Add modal focus scopes, captured pointer/key events, semantic control state, spatial focus navigation and image invalidation. Fix inherited scale, scroll padding, fractional text wrapping and long-token truncation. Bound font compilation in a worker, serialize output writers, and add cross-browser regression coverage and production integration documentation.

  The layout reactor ABI is now version 2 to expose computed scroll padding. Default assets update automatically; applications supplying a custom layout module must replace it with the module from this package or rebuild their bridge.

## 0.2.0

### Minor Changes

- 81204f7: Add a portable, configuration-driven font atlas CLI. Generate MTSDF PNG atlases and JSON metrics from outline TTF, OTF, WOFF and WOFF2 files using the bundled WASI compiler, with variable-font axes, input/output caching, configuration validation, a JSON schema and useful diagnostics. No native compiler, external executable or network access is required when running the CLI.

  Configure public npm releases through Changesets version pull requests and GitHub Actions trusted publishing.
