# Threaded rendering: a retained compositor in C++23

**Status: approved on 2026-12-31. Phase 1 built the core in
[native/compositor](../native/compositor/README.md). Phase 2 runs it in a worker with
`createUI({ compositor: true })`, which is experimental and off by default. Phase 3 moves
text fields with it, and lets the browser scroll tiles that the worker draws.** Tracker: [#88](https://github.com/VictorQueiroz/ludic-canvas/issues/88).

## Recommendation

**Build one retained compositor in C++23 and run it off the main thread, on
macOS, Linux, Windows and the web.** The main thread keeps React, Yoga, text
measurement, text fields and accessibility. It sends layers and the motion that
starts with them. The compositor keeps the layers, runs springs and scrolling on
its own clock, and draws.

The prototype supports this:

1. **Motion survives a blocked main thread.** During a block of one second,
   today's renderer stopped for 1014 ms in Chrome. The compositor's longest gap
   was 19 ms. In WebKit it was 40 ms, or 24 ms with a timer of its own.
2. **The same code draws everywhere.** The native build on macOS matched
   Chrome's pixels exactly at four moments of a moving scene.
3. **Shared memory is not needed.** Transferred buffers were as smooth in every
   test. It stays an optional transport.
4. **Text fields can stay exactly in place,** if the browser moves the field and
   the pixels under it together. Every other method we tried was sometimes one
   or two frames off.

It also has limits that no design can remove:

- **Browsers deliver input to the page's thread.** While that thread is blocked,
  running motion continues, but a new press, key or drag waits. Only the
  browser's own scrolling still responds, so scrolling keeps using it.
- **It is not faster for ordinary updates.** React, layout and text cost the
  same as before. A typed character reaches the canvas about 3 ms later at the
  median, and up to one frame later at worst.

## Architecture

```text
Main thread                               Compositor thread
React → Yoga → text → layers + motion ──▶ retained layers
Text fields, accessibility, input         springs and scrolling, own clock
       ▲                                  batching → GLES 3 / WebGL 2
       └── settled and interrupted ───────┘
```

| Part                 | Web                                        | Native                                                 |
| -------------------- | ------------------------------------------ | ------------------------------------------------------ |
| Compositor core      | C++23 as WebAssembly in a dedicated worker | The same C++23 on a `std::thread`                      |
| Graphics             | WebGL 2 on an `OffscreenCanvas`            | OpenGL ES 3: ANGLE on macOS and Windows, Mesa on Linux |
| Shaders              | The ones the package ships today           | The same source                                        |
| Transport            | Transferred buffers, or shared memory      | An ordered queue in memory                             |
| Clock                | The worker's animation frames, or a timer  | The display, with a timer as fallback                  |
| Without a compositor | Today's renderer on the page's thread      | The same core, called inline                           |

**What crosses.** The layer format already exists: version 2 of the
[retained layer protocol](PORTABILITY.md#retained-layer-protocol), with motion.
Each commit builds on the one before, so either transport delivers every commit, in
order. An unchanged layer is a reference, so a commit during motion was 4.7 KB here,
against 931 KB for the first frame.

**Motion is exact, not streamed.** Springs and decay are closed formulas. Given
the same start time, the compositor, the main thread and a browser animation
compute the same position at any moment. Even the bounce at the end of a list
starts at a calculated time, not at the first frame that notices it. So the main
thread always knows where a layer is, for hit testing and accessibility, without
asking.

**One thread per graphics context.** Only the compositor touches it. There is no
global active root: each root owns its compositor.

## What was measured

The [prototype](../tests/benchmarks/threading/compositor) is outside the
published package. A 300-row list coasts while 24 cards and a text field follow
springs, on a 2000 × 1400 canvas. `Today` is the current renderer on the page's
thread. The [raw results](qualification/threading) hold these figures, except
where a line says that a check was made by hand.

Measured on an Apple M3 with 8 cores and 8 GB, in headless Chrome 159 and
Playwright's WebKit 27.2, three runs each. Linux and Windows ran on GitHub's
machines, which have no graphics card.

### Motion with the main thread blocked

Time between submitted frames over two seconds, in milliseconds. 60 Hz is 16.7.
"Longest" is the worst gap in three runs.

| Browser | Main thread                | Renderer           | 95th percentile | Longest |
| ------- | -------------------------- | ------------------ | --------------: | ------: |
| Chrome  | Free                       | Today              |            18.2 |      19 |
|         |                            | Compositor         |            18.1 |      19 |
|         | Blocked 40 of every 100 ms | Today              |            53.0 |      58 |
|         |                            | Compositor         |            18.1 |      19 |
|         | Blocked once for 1000 ms   | Today              |            18.0 |    1014 |
|         |                            | Compositor         |            18.4 |      19 |
|         |                            | With shared memory |            17.9 |      19 |
| WebKit  | Free                       | Today              |            18.1 |      27 |
|         |                            | Compositor         |            21.6 |      84 |
|         | Blocked 40 of every 100 ms | Today              |            52.7 |      58 |
|         |                            | Compositor         |            21.7 |      27 |
|         | Blocked once for 1000 ms   | Today              |            17.8 |    1018 |
|         |                            | Compositor         |            21.7 |      40 |
|         |                            | With shared memory |            21.8 |      22 |
|         |                            | With a timer       |            22.0 |      24 |

- **One WebKit run with a free page had an 84 ms gap** in the compositor. The
  other two stayed at 22 ms. The cause is unknown. Other checks were running on
  the same Mac.
- **WebKit gives workers about 51 animation frames a second,** not 60. A timer
  brought it to 60 submissions. Whether each one reaches the screen needs a real
  display.
- The page committed new frames about ten times a second during the motion. That
  did not disturb it.

### The same code as a native program

The main thread was busy for 40 of every 100 ms, then for one second. A separate
input thread sent scroll events straight to the compositor.

| Machine                | Graphics                          | Median gap | 95th percentile |   Longest | Input to drawn, median |
| ---------------------- | --------------------------------- | ---------: | --------------: | --------: | ---------------------: |
| Apple M3, macOS 27.2   | ANGLE on Metal                    |    16.7 ms |         22.3 ms |   24.0 ms |                11.9 ms |
| GitHub, Ubuntu 24.04   | Mesa, in software                 |    15.1 ms |         17.4 ms |   22.7 ms |                20.6 ms |
| GitHub, Windows Server | ANGLE on Direct3D 11, in software |  No result |       No result | No result |              No result |

- **Pixels.** macOS matched Chrome on the same machine exactly: none of 11.2
  million color values differed, at rest or at three moments of the motion. On
  Linux the two sides use different software renderers. They differed by at most
  12 of 255.
- **Windows** drew the same scene as macOS, with at most 2 of 255 between them.
  That check was made by hand, with identical input files.
  Against Chromium on the same machine, three moments differed by at most 9. The
  last had larger differences, up to 242, and the cause is not known.
  Microsoft's software renderer drew only 3 frames in 4 seconds, so there is no
  timing result for Windows.
- **Not every copy of ANGLE works.** The one inside Firefox accepted every call on
  Windows and returned an empty picture. The result above uses Electron's.
  Chrome, Edge and newer versions of Electron no longer ship ANGLE as separate
  libraries there, so a native host for Windows must bring its own copy.
- **Against today's renderer,** 195 of 11.2 million values differ, leaving out a
  scrollbar that the prototype does not draw.
- The thread, address and undefined-behavior sanitizers found nothing on
  macOS, in runs made by hand.
- macOS used the copy of ANGLE inside the system's WebKit. That is fine for an
  experiment, but a product must ship its own.
- These programs draw offscreen. There is no window, display timing or platform
  text field in this evidence.

### Text fields over moving content

This was measured when a text field was a DOM element above the canvas. Fields are
now drawn on the canvas, so there is nothing left to keep in step. Recordings compared a
marker drawn by the compositor with one in the element, in the same image. The
field moves at up to about 2000 pixels a second, so one frame is up to 32 pixels.

Distance between the two at the 95th percentile, in CSS pixels. The range covers
all runs, three in Chrome and two in WebKit.

| How the field follows                                   | Chrome, free | Chrome, blocked | WebKit, free | WebKit, blocked |
| ------------------------------------------------------- | -----------: | --------------: | -----------: | --------------: |
| The compositor reports positions                        |         4–20 |         374–382 |        35–42 |         353–387 |
| The page computes the same motion every frame           |         1–32 |         373–376 |        12–37 |         360–365 |
| A browser animation of the same motion                  |        31–32 |              32 |        31–74 |           40–47 |
| **The browser moves the field and its pixels together** |            1 |               1 |            1 |               1 |

- The first two stop when the page stops.
- A browser animation keeps moving, but it and the worker's canvas reach the
  screen through different paths. They were zero to two frames apart, and it
  changed between runs. Predicting ahead by one frame fixed some runs and
  doubled the error in others, so it is not a solution.
- Giving the field's layer a surface of its own removes the question. Its pixels
  and the element share one parent, and the browser moves that parent.

WebKit was read from 25-per-second video, which is less sharp than Chrome's
recorder. The prototype sets up the separate surface before the motion starts;
doing that at the moment a spring begins is not tested.

### Editing and accessibility

In both browsers, the compositor gave the same results as today's renderer:

- Typing into the field while it moved kept the text, the caret position and the
  focus.
- Keys pressed during a 600 ms block arrived in order afterwards.
- Composition input into the moving field worked in Chrome. WebKit's was not
  tested, because the test tool cannot send it.
- All 326 accessibility nodes were present, with an identical tree. After a
  coast, a row's position matched to 0.02 pixels.

| Key press to…                          | Today, median / worst | Compositor, median / worst |
| -------------------------------------- | --------------------: | -------------------------: |
| The character in the field             |          0.1 / 0.9 ms |               0.1 / 0.1 ms |
| Canvas text that depends on it, Chrome |             9 / 27 ms |                 18 / 37 ms |
| The same, WebKit                       |            11 / 21 ms |                 15 / 38 ms |

Each has nine key presses, so read them as an indication. While content moves,
the page refreshes accessibility positions ten times a second. During a block
they are out of date until it ends. No screen reader was tested.

### The browser's own scrolling

The browser scrolled ordinary elements holding tiles that a worker had drawn,
with a text field among them. A smooth scroll of 1800 pixels began just before a
one-second block, in Chrome:

| Tiles drawn ahead | Memory | Page    | Longest gap | Empty area seen      |
| ----------------- | -----: | ------- | ----------: | -------------------- |
| 6, of 300 pixels  |  13 MB | Free    |       17 ms | None                 |
| 6                 |  13 MB | Blocked |       50 ms | All of it, at 250 ms |
| 12                |  25 MB | Blocked |       33 ms | None                 |

The field stayed within 0.2 pixels of the tiles throughout. So native scrolling
works during a block exactly as far as tiles are ready. Today's limit for them is
16 MB per region.

This used a scroll that the page started. Chrome's test interface sends wheel
events through the page's thread, even over a plain list, so a person's wheel or
finger during a block is **not measured here**.

### Cost

- **Download:** 37 KB for the WebAssembly and 2 KB for the worker, compressed.
  The prototype does not draw images, lines, glows or backdrop effects yet, so
  the real module will be larger. Today's renderer must stay as the fallback, so
  this is added, not exchanged.
- **Startup:** 59 ms against 46 ms today in Chrome, and 60 ms against 54 ms in
  WebKit, with a free page. Across all conditions it added 4 to 18 ms.
- **Memory:** not measured in total.

### On machines without a graphics card

GitHub's machines draw in software, a few frames a second. That is no guide to
real hardware, but the comparison still holds. Chromium 156, 95th percentile:

| Machine | Main thread              |   Today | Compositor |
| ------- | ------------------------ | ------: | ---------: |
| Linux   | Free                     |  270 ms |     316 ms |
|         | Blocked once for 1000 ms | 1232 ms |     302 ms |
| Windows | Free                     |  159 ms |     172 ms |
|         | Blocked once for 1000 ms | 1159 ms |     174 ms |

- A field and its pixels moved together stayed within 1.1 pixels on both.
- Input suffers when drawing is this slow. On Linux, a key took at least 257 ms at
  worst to reach the canvas through the compositor, against 15 ms today. The Linux
  and Windows runs could count a frame drawn just before the edit arrived, so their
  figures for this are lower limits. The Mac figures above were measured again
  after that was fixed. Phase 2 must
  decide whether to prefer today's renderer when there is no graphics card.
- **Firefox on Windows** needed about 1.3 seconds for each frame, with either
  renderer. Typing, accessibility and pixels matched, but motion says nothing.
- **Firefox on Linux** gave the page no WebGL, and **WebKit on Linux** gave the
  worker none. So neither has a result, and WebKit shows that a page can have
  WebGL when a worker does not. The fallback must ask the worker, not the page.
- The scrolling recording saw no motion on Windows. That test has results for
  macOS and Linux only.

### Limits of this evidence

One Mac, headless browsers, no phone, no high-refresh screen and no window. Frame
gaps are submissions, not light leaving a display. That comparison stays in
[#275](https://github.com/VictorQueiroz/ludic-canvas/issues/275). The scene has
text, rectangles, borders, clips and springs on position and opacity. The
prototype fades a layer by fading each shape in it, which is wrong where shapes
overlap.

## Answers

### Is it faster?

Smoother, not faster. It removes stalls from motion. It adds 4 to 18 ms to
startup and up to a frame between an edit and the canvas. Page work is the same.

An earlier experiment measured the alternatives. A worker that only replays
drawing took no time off the page: about 3.3 ms per frame remained, because
React, layout and text are the cost. A whole application in a worker stayed
smooth, but lost text fields, accessibility and native scrolling. Those results
are still in the [raw data](qualification/threading), in the files without
`compositor` in their names. Run 1's `shared` rows there are invalid, because a
frame could be overwritten while it was read. With every core busy, a drawing
worker's gaps rose from 19 to 23 ms in Chrome. The compositor was not tested
under that load.

### What stays on the main thread, and how does it stay in step?

React, Yoga, text, text fields, accessibility and input. Three rules keep them in
step with the compositor:

1. **Motion has one description.** Both sides compute positions from the same
   formula and start time. Interrupting a spring starts the next one from the
   computed position and speed.
2. **A layer with a text field gets its own surface** while it moves, and the
   browser moves both. Content drawn above the field has the same limit as
   today: the element is on top.
3. **Scroll regions use the browser's scroller** over tiles that the compositor
   draws. Without that, a region scrolls in the canvas: a coast continues during
   a block, but dragging waits for the page.

`preventDefault`, focus and pointer capture do not change, because input stays on
the page's thread.

### Who owns Yoga and text measurement?

The thread that runs React. `measureText`, `onLayout` and Yoga's callbacks need
answers at once.

### What if the application supplies its own WebGL context?

That root keeps today's renderer. A context cannot move between threads, and the
interface must draw between the application's own passes. Asking for the
compositor together with a context is an error, not a silent fallback.

### One worker per page or per application? What about a crash?

One compositor per root. A worker that fails or stops answering is replaced, with
a fresh canvas, because a transferred one cannot be taken back. All state is on
the main thread, so the next commit restores the picture with full layers. After
two failures the root uses today's renderer and reports why. A lost context is
handled the same way, without a new worker. The prototype does not test recovery.

A slow or failing application cannot stop another one's motion, but workers do
share the graphics card. Sharing one context between roots stays useful for pages
with many roots, where browsers drop contexts beyond 16. That is a separate
option, described in [Several roots on one context](#several-roots-on-one-context).

### How are workers and WebAssembly packaged under strict security policies?

As files next to the module that uses them, loaded by URL, never from a blob. A
page needs `worker-src` and `script-src` for its own origin, `connect-src` for
the module, and `'wasm-unsafe-eval'`, which layout already needs. The module is
not threaded, so it never needs isolation headers. Phase 2 tests a strict policy.

### Which browsers support each mode?

First versions, from
[MDN's compatibility data](https://github.com/mdn/browser-compat-data):

| Need                                      | Chrome | Firefox | Safari and iOS |
| ----------------------------------------- | -----: | ------: | -------------: |
| WebGL on `OffscreenCanvas` in a worker    |     69 |     105 |             17 |
| Animation frames in a worker              |     69 |      99 |           16.4 |
| Module workers                            |     80 |     114 |             15 |
| **Compositor**, all of the above          | **80** | **114** |         **17** |
| Shared memory, with isolation             |     74 |      78 |           15.2 |
| Isolation with `credentialless` embedding |     96 |     119 |  Not supported |

Older browsers keep today's renderer. The root reports the mode it chose and why.
Smooth motion was measured in Chrome and WebKit. In CI, Firefox on Linux also drew
about 60 pictures a second while the page was blocked, without a graphics card. The
first picture on a new canvas still waits for the page there.

### What must move from TypeScript to C++, and in what order?

1. Layer decoding, springs, scrolling and batching: the compositor core. Spring
   sampling is already C++ and is used unchanged.
2. The remaining drawing: images, lines, glows, backdrop effects and group
   opacity.
3. Nothing else is required. The painter stays in TypeScript on React's thread
   unless [#134](https://github.com/VictorQueiroz/ludic-canvas/issues/134) finds
   a gain in moving it.

## Native hosts

Today's experimental host is macOS only. It runs JavaScript on the thread that
owns the window and draws with Skia. To meet the goal, it changes in two ways:

- **JavaScript leaves the window's thread.** That thread then stays free for
  platform text fields, accessibility and input, which it can send straight to
  the compositor. This is what makes native better than the web here: dragging
  also works while the application is busy.
- **The compositor replaces Skia** for what the shared shaders cover. Skia
  remains until images and effects match.

Linux and Windows need a window, input, text fields and accessibility of their
own. The compositor is the small part of that work. On macOS a platform text field
[stays in step](#what-phase-4-found) with moving content. Linux and Windows are not
measured.

## Phases

Each ships alone and can be reverted alone. Today's renderer stays the default
through phase 4.

| Phase | Work                                                              | Default                          | Issue                                                                                                                              |
| ----- | ----------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1     | The compositor core in C++23, tested on macOS, Linux and Windows  | Not used by the package          | [#310](https://github.com/VictorQueiroz/ludic-canvas/issues/310)                                                                   |
| 2     | The web compositor in a worker, for layers without text fields    | Opt-in                           | [#317](https://github.com/VictorQueiroz/ludic-canvas/issues/317)                                                                   |
| 3     | Text fields and native scrolling with the compositor              | Part of the same option          | [#318](https://github.com/VictorQueiroz/ludic-canvas/issues/318)                                                                   |
| 4     | Native hosts: macOS first, then Linux and Windows                 | Experimental, as today           | [#319](https://github.com/VictorQueiroz/ludic-canvas/issues/319)                                                                   |
| 5     | Make it the default on the web, with today's renderer as fallback | Needs evidence from real devices | [#275](https://github.com/VictorQueiroz/ludic-canvas/issues/275), [#137](https://github.com/VictorQueiroz/ludic-canvas/issues/137) |
| Apart | Several roots share one context                                   | Opt-in                           | [#309](https://github.com/VictorQueiroz/ludic-canvas/issues/309)                                                                   |

Phases 2 and 4 need phase 1. Phase 3 needs phase 2. Shared memory is an optional
step inside phase 2.

## Rejected alternatives

| Alternative                              | Why not                                                                                 |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| A worker that only replays drawing       | Takes no work off the page, and stops when the page stops                               |
| The whole application in a worker (#311) | Loses text fields, accessibility and native scrolling, which #312 would have to rebuild |
| Skia everywhere                          | Its web build is a 3 MB download, compressed, and the pictures would change             |
| WebGPU everywhere                        | Missing or new in many browsers. The core can gain it later behind the same small layer |
| A different renderer on each platform    | Today's situation. Every effect is written twice and drifts apart                       |
| Shared memory as the base                | No smoother here, and needs headers that break embedded content                         |
| Threaded WebAssembly                     | Needs shared memory, and nothing here waits for more cores                              |
| Browser animations for all layers        | One surface per layer costs memory, and native hosts would need a second implementation |

## Risks

- **Two renderers on the web** until the default changes. Phase 1 starts with
  tests that compare pixels between them.
- **A field's own surface** costs memory and a handover at the start of motion.
  A visible flash there would be worse than a one-frame lag.
- **WebKit** gives workers uneven frames, and its CI already runs out of
  graphics memory ([#306](https://github.com/VictorQueiroz/ludic-canvas/issues/306)).
- **ANGLE** adds a large dependency to macOS and Windows builds.
- **Silent fallback** hides problems, so every root reports its mode and reason.

## Decisions

The maintainer approved all six recommendations.

| #   | Decision                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------- |
| 1   | Build the retained C++ compositor as described, starting with phase 1                                       |
| 2   | Use OpenGL ES through ANGLE and Mesa as the one graphics layer. It keeps today's shaders                    |
| 3   | Move a text field and its pixels together, on a surface of their own                                        |
| 4   | Accept that a blocked web page cannot take new canvas input. Use the browser's scrolling where that matters |
| 5   | Make it the web default only after phase 3, with evidence from real phones and displays                     |
| 6   | Replace Skia in the native host once images and effects match                                               |

## What phase 1 found

Moving the prototype into [native/compositor](../native/compositor) showed
places where it was wrong or the design was silent. The measurements above do not
depend on them.

- **A refused frame was lost in silence.** Later frames then built on a picture
  that was never shown. Now every commit names the commit its layer references
  mean. If that is not the one on screen, it is refused too, and each refusal is
  reported. The application recovers with a commit that holds every layer in full.
- **A finished animation never gave its layer back.** It now follows the contract
  the browser renderer already has: the end value holds until a change without
  motion clears it.
- **Scroll state outlived its layer.** A region now ends with the commit that no
  longer lists it. Input for a region that is gone does nothing, because input
  from another thread can always arrive late.
- **Shrinking content was not covered.** Content that shrinks while it is scrolled
  past its new end now springs back, and the main thread is told, because a commit
  can change a scroll just as input can.
- **Reduced motion did not reach scrolling.** It now stops coasting, as the
  browser renderer does.
- **Two roots cannot share one ANGLE display.** Each root draws on its own
  thread. Through a shared EGL display on macOS, two threads waited for each other
  forever in 14 of 19 runs on a busy computer, or read wrong pixels. On Windows, 8
  of 20 rounds read wrong pixels. With a display for each root, every run passed:
  8 on macOS (40 rounds each) and 6 on Windows (20 each). A native host in phase 2
  must keep this rule. On Windows that takes a device context for each root.
- **A macOS host must bring its own ANGLE too.** The copy inside macOS 27.2 gives
  each root a display. On GitHub's machines with macOS 15 and 26, the system's copy
  lacks that option (`EGL_ANGLE_platform_angle_display_key`) and opens no keyed
  display. The copy in Playwright's WebKit has it on all three, so the tests use it.
- **Fading was wrong.** The prototype faded every shape by itself, so overlapping
  shapes showed through each other. A layer now fades as a group. That costs one
  extra pass and one surface-sized texture for each level of nested fading.
- **Some content moves without motion.** Pulsing glows and marching dashes depend on
  the clock alone. A scene that shows one keeps asking for pictures, so it never
  rests.
- **The pixels match.** On one Mac, 13 scenes drew the same bytes in Chrome, in
  WebKit and in the native program. Today's renderer drew 11 of them, without the
  two that move, and differed by at most one step of 255. Between two graphics drivers the difference
  reaches 18 steps at edges, for today's renderer as well.
- **The download grew.** The module is 54 KB compressed, against 37 KB for the
  prototype with the same compiler options. It now draws images, lines, glows and
  treated surfaces. Backdrop blur and inner glow came later and add more, and today's
  renderer still ships beside it.
- **OpenGL functions were global.** Two roots may use different libraries, so each
  painter has its own table.

## What phase 2 found

`createUI({ compositor: true })` runs the packaged module, with the prototype's
scene. An Apple M3, a 2000 × 1400 canvas, three runs each, in milliseconds between
submitted pictures:

| Browser | Page                       | Renderer | 95th percentile | Longest in each run |
| ------- | -------------------------- | -------- | --------------: | ------------------- |
| Chrome  | Free                       | Today    |            18.3 | 19, 19, 19          |
|         |                            | Worker   |            18.1 | 19, 19, 19          |
|         | Blocked 40 of every 100 ms | Today    |            51.4 | 56, 55, 56          |
|         |                            | Worker   |            18.0 | 19, 19, 18          |
|         | Blocked once for 1000 ms   | Today    |            18.6 | 1017, 1018, 1005    |
|         |                            | Worker   |            17.4 | 19, 17, 17          |
| WebKit  | Free                       | Today    |            18.4 | 19, 19, 20          |
|         |                            | Worker   |            20.2 | 21, 22, 21          |
|         | Blocked 40 of every 100 ms | Today    |            54.5 | 58, 58, 57          |
|         |                            | Worker   |            20.6 | 22, 25, 25          |
|         | Blocked once for 1000 ms   | Today    |            18.6 | 1012, 1018, 1014    |
|         |                            | Worker   |            21.4 | 42, 25, 22          |

- **The worker costs the page a little.** The 95th percentile of its work in a frame
  was 4.9 ms against 4.4 ms in Chrome. Startup took 70 to 84 ms against 61 to 72 ms.
- **One earlier run in Chrome had a gap of 144 ms** in the worker, on a free page. It
  did not come back in 18 more runs of the worker, in four new browsers. The cause is
  unknown.
- **A software graphics driver pauses** for about 170 ms in the first coast of a page,
  in Chromium. The option does not use such a driver unless it is asked to.
- **The phase 1 scroll formula is not used on the web.** The compositor's own fling
  bounces at an end. The page stops there and hands the rest of the travel to the
  region around it. With two formulas, hit testing would disagree with the picture. So
  the page sends the rest of its own path once, as keyframes that stay within 0.1
  pixels of it. Native hosts stop at an end too, and macOS sends the coast itself. So there
  the compositor needs neither formula.
- **WebKit draws by a timer in the worker,** which brought it from about 51 to 59
  pictures a second. Whether each one reaches the screen needs a real display.
- **Without a graphics card, the page draws.** Input was up to 17 times slower through
  a software driver in phase 1. The root reports `compositor:no-graphics-card`.
- **Input during motion starts from what shows.** A page that was busy is behind the
  picture. A touch, wheel or key now takes the content from where the worker has it.
- **Some motion stays on the page:** regions and layers with text fields, until phase 3,
  native scrolling, regions with rows that are leaving, regions with `scrollContent`, whose
  rows only the application can choose, and coasts over 6000 pixels.
- **A virtual list prepares every row that a coast will pass,** up to 6000 pixels, when
  the coast starts. Rows that are expensive to mount cost that frame more than today.
- **Shared memory was left out.** Messages kept pictures as even as a free page does, so
  there is nothing measured for it to improve.
- **The download is 60 KB** for the module and 5 KB for the worker, compressed, and only
  where the option is on.
- **Strict security policies work** in Chromium, Firefox and WebKit: files from the
  package's own URLs, never a blob. A policy without `worker-src` for its origin gives
  today's renderer and `compositor:worker-blocked`.

These are headless browsers on one Mac. Phones and real displays belong to
[#275](https://github.com/VictorQueiroz/ludic-canvas/issues/275).

## What phase 3 found

### Text fields that move

**Superseded: the canvas draws text fields now, so the worker moves them like everything else,**
in layers and in canvas-scrolled regions, without a canvas of their own and without the limits
below. The results stay here for editors that a host leaves to its platform. The modules that
carry those (`src/browser/compositor/fields.ts`, `src/browser/field-carrier.ts`) remain, but no
browser root uses them.

A half transparent panel with a text field springs across 550 pixels, turns back before
it arrives, and goes out again. Recordings compare the field, which the browser draws,
with a square beside it that the worker draws. A busy page is blocked for most of each
way. Distance in CSS pixels, over every image in which the panel moved:

| Browser | Page    | Runs | 95th percentile | Longest in each run                     | Images without the panel |
| ------- | ------- | ---: | --------------: | --------------------------------------- | -----------------------: |
| Chrome  | Free    |   12 |               1 | 1 in all                                |                        0 |
|         | Blocked |   12 |               1 | 1 in 11 runs, and 89 for one image once |                        0 |
| WebKit  | Free    |    6 |               2 | 2 in 4 runs, then 4 and 18              |                        0 |
|         | Blocked |    6 |               2 | 2 in 5 runs, and 21 once                |                        0 |

The same Apple M3, headless, while other work kept it busy. WebKit was read from video with
25 images a second, so one image is up to 100 pixels of travel.

- **The first version had a flash.** Chrome shows the first picture of a new canvas only
  after the page has painted. The worker had already left the layer out of its own
  picture, so the panel was missing for one image on a free page and for 15 on a blocked
  one. Now the worker waits until the page shows the new canvas.
- **Two canvases do not always change together.** Even then, 4 of 24 runs in Chrome lost the
  panel for one image. So the layer shows on both canvases for one picture, when it leaves
  the worker's picture and when it returns. Nothing is ever missing. A half transparent
  layer is denser for that one picture.
- **Until the handover the two move separately.** That takes about three pictures in Chrome.
  The browser already plays the field's motion, but it can be a frame or two away from the
  pixels. If the page is blocked before the handover, this lasts until the page is free.
  WebKit does not wait for the page, and hands over at once. Waiting there kept the two up to 170
  pixels apart during a block.
- **An interrupted motion keeps its canvas.** Only the browser's animation is replaced.
- **The canvas is released when the layer rests.** It costs the layer's size in pixels, at
  twice the size at most if the layer grows, and never more than 16 MB.
- **The page still moves some layers with fields,** as before: under something else that is
  drawn over them, inside or around another moving layer with the same field, with a
  backdrop blur, which needs the pixels behind it, or too large for 16 MB. If only the way leads under something, the worker moves the layer without a
  canvas of its own, and the two can be a frame or two apart.
- **A coast through a canvas-scrolled region with fields stays on the page.** Its surface would
  need to hold everything that passes, which rarely fits in 16 MB.
- **Editing goes on.** Typing, the caret, selection, undo, the clipboard, focus and
  composition work in a field that moves, turns back and comes to rest, in Chromium, Firefox
  and WebKit. Real composition input comes from Chromium's test interface. The other two get the
  same events from a script.
- **A worker that fails during the motion costs the focus, not the text.** Nothing can be drawn until
  another one is ready, so fields are suspended, as after any lost context.

No screen reader and no phone was tested.

### Tiles that the browser scrolls

**These recordings had text fields as elements between the tiles. The canvas draws fields now, so
they are on the tiles,** and what is said below about fields and pixels no longer applies. The
recordings were not repeated.

With `scrollMode: 'native'` or `'auto'` the browser scrolls a region, and the worker draws
its tiles. A list of 1,800 pixels scrolled smoothly to its end in about 0.7 seconds, on a
free page and on one blocked for a second. Each recording has 42 pictures. Chrome on the
same Mac, headless. Three runs with 128 pixels differed by one picture at most. One run with 256.
The ranges cover regions that had last scrolled up and regions that had last scrolled down,
which have most of their tiles behind or ahead of this scroll. A region that never moved
was not measured:

| Region and budget      | Tile height | Free page: pictures with a gap, largest gap | Blocked page: first gap |
| ---------------------- | ----------: | ------------------------------------------: | ----------------------: |
| 390 × 700 at 3x, 16 MB |         256 |                          38 or 39, 59% high |                 At once |
|                        |         128 |                                 4, 21% high |     After 117 to 133 ms |
| 900 × 600 at 2x, 16 MB |         256 |                          26 or 27, 52% high |                 At once |
|                        |         128 |                                  1, 8% high |     After 133 to 150 ms |
| The same, 32 MB        |         256 |                                        None |     After 183 to 250 ms |
|                        |         128 |                                        None |     After 183 to 267 ms |

**WebKit could not be measured well.** Its recordings have only four to six pictures of the
same scroll, about 200 ms apart. On a free page one to three of them had a gap with 16 MB in
most runs. While the page was blocked most recordings show nothing for about a second, so they do not
say whether WebKit scrolls then.

- **16 MB does not last for a second of fast scrolling.** It holds less than one more screen.
  Once it is used up, every later picture is empty until the page is free. 32 MB also
  lasts for a quarter of a second at most. So the limit stays, and `nativeScrollBudgetBytes` raises it.
- **Tiles are 128 pixels high instead of 256,** because a small tile wastes less of the
  budget above and below the screen. All of the budget is used. Once a region has moved,
  a quarter of what is not visible stays behind it and the rest is ahead.
- **Where tiles run out, the region's background shows,** with the text fields and without
  the rest. The missing tiles are drawn when the page is free.
- **Fields and pixels stay together,** because both are in the scrolled element: 0 pixels apart in
  every picture of 36 recordings in Chrome, and at most 1 in 35 of 36 in WebKit. One had a
  picture with 36. WebKit often shows rows before their fields, in up to five of the
  six pictures. Chrome did so for one picture in 3 of 36 recordings.
- **New content is a frame or two late.** A tile keeps its old pixels until then.
- **Chromium copies a tile through the whole canvas.** With software rendering on GitHub's Linux
  machines, some pages opened with several tiles black, and they stayed so until the content changed.
  In each case that was logged, the browser's graphics process had no buffer behind the WebGL canvas
  for that frame, so what was drawn in it was lost. Bitmaps made from the canvas itself gave 39 such
  pages of 2,000. Taking the whole canvas first and cutting the tile from that gave none of 2,000.
  Why that helps is not proven. Firefox and WebKit copy straight from the canvas.
- **A layer that passes over a region makes it scroll in the canvas.** If the page is blocked
  before it can arrange that, the layer passes under the tiles.

The system's own input was tested too, with the page blocked, in GitHub Actions. Pictures
of the screen tell what moved:

| Browser                              | Input       | The list during the block               |
| ------------------------------------ | ----------- | --------------------------------------- |
| Chrome 133 on an Android 16 emulator | `adb` swipe | Moves 419 to 436 pixels                 |
| Firefox 162 on Linux                 | X11 wheel   | Moves                                   |
| Chrome 159 on Linux, normal pixels   | X11 wheel   | Moves, with `will-change` on the region |

- **Chrome needs a hint on screens with few pixels.** Without it, it scrolls a transparent
  element in the page's thread. Even a plain list over the page waited.
  The run in the table set the hint from the test. Ludic sets the same one now, and that was not run again.
- **No wheel listener may be around the region.** Browsers ask the page before they scroll
  below one that can refuse. Ludic's own are removed while the pointer is over such a region.
- **An emulator is not a phone.** It shows that touch does not wait for the page, and nothing
  about how smooth that is.

**Not tested: a real phone or tablet, a real trackpad or wheel, and a screen reader.**

## What phase 4 found

**An AppKit text field stays in step with moving pixels, also while the main thread is
blocked,** if the compositor shows its picture and moves the field in one Core Animation
transaction. No other way that leaves the motion to the compositor did.

A compositor on a thread of its own drew a red mark that followed a spring, at up to 18
points from one picture to the next. A real `NSTextField` was meant to stay beside it.
ScreenCaptureKit recorded the window as the window server put it together, and the
distance between the two was measured in each recorded picture. An Apple M3, macOS 27, a
60 Hz display, three runs of 2.6 seconds each, while other builds kept the machine busy.
Each cell has the 95th percentile and the longest distance in points, the worst of the
three runs:

| How the field follows                                                           | Main thread free | Blocked 40 of every 100 ms | Blocked once for 1000 ms |
| ------------------------------------------------------------------------------- | ---------------: | -------------------------: | -----------------------: |
| The compositor tells the main thread, which moves the field; ANGLE's swap chain |          31 / 34 |                    17 / 36 |                244 / 256 |
| The main thread computes the same formula; swap chain                           |          17 / 18 |                    17 / 34 |                252 / 266 |
| Core Animation plays the same motion; swap chain                                |          42 / 45 |                    31 / 51 |                  33 / 50 |
| The main thread computes; IOSurface pictures                                    |          14 / 17 |                    31 / 53 |                241 / 253 |
| Core Animation plays; IOSurface pictures                                        |          12 / 18 |                     8 / 16 |                  11 / 17 |
| **Picture and field in one transaction**                                        |      0.24 / 0.25 |                0.24 / 0.25 |              0.23 / 0.25 |
| **The same, and the main thread moves the real frame ten times a second**       |      0.24 / 0.25 |                0.24 / 0.25 |              0.24 / 0.25 |
| Core Animation moves both in one layer                                          |      0.24 / 0.25 |                0.24 / 0.25 |              0.23 / 0.25 |

- **One transaction is enough, and needed.** The compositor draws into an IOSurface, waits
  for the graphics card, and then sets the layer's contents and the transform above the
  field together. The remaining quarter of a point is the edge of a pixel.
- **The same formula is not enough.** A field that Core Animation moves by itself, with the
  same spring and the same clock, was mostly exact but still a whole picture off at times.
  Two transactions can land on different refreshes.
- **ANGLE's own swap chain is always at least a picture away.** It shows its pictures outside
  any transaction. So the macOS host cannot use it where a field moves.
- **The field's real place can follow.** Typing, the candidate window of an input method and
  accessibility use the view's frame, not the transform. The main thread can move the frame
  to where the field shows and clear the transform, in one transaction and under a lock that
  the compositor holds while it shows a picture. Done ten times a second, nothing was seen.
  The place must be that of the picture on screen, not of the one being drawn: with that
  mistake, one picture of 1,413 had the field 14 points away.
- **A shared parent layer works as well,** but only for motion that Core Animation can play by
  itself. Scrolling that follows a finger is not.

The limits: these are the window server's pictures, not light from a display. It is one
Mac at 60 Hz, one field and one window. The load was a blocked main thread, not a busy
graphics card. One of the 72 recordings, of the shared parent layer, came back empty for a
reason that was not found. The raw results are in
[window-macos-fields.json](qualification/threading/window-macos-fields.json).

In the macOS host the application has a thread of its own too. The window's thread never waits
for it, and takes three things on itself. It counts what the user types, so that an older value
of the application does not replace newer text. It asks about a key and lets the text field
have it only once the application has declined. It ends an application that is still busy five
seconds after its user has quit. `native:test:compositor` checks these in a real window.

The [Linux](PORTABILITY.md#the-linux-host) and [Windows](PORTABILITY.md#the-windows-host) hosts work the
same way. What they share is in [native/desktop](../native/desktop), which also runs without a window.
CI checks both with real input events and an accessibility client, on displays that nobody sees. So it
is not measured whether their text fields stay in step with moving content.

## Several roots on one context

[#309](https://github.com/VictorQueiroz/ludic-canvas/issues/309) is built as
`createUIHost()`, and off by default. It runs on the main thread, and cannot be
combined with the compositor. The roots of a host share one WebGL context, the
shaders, font textures, the compiled layout module and the frame loop. Each picture
is copied to the root's own canvas.

- **Layout code is shared, layout memory is not.** Each root has its own instance
  of the module, because the pixel grid is a setting of the whole instance.
- **The shared surface is as large as the largest root in each direction.** Very
  different shapes, such as a wide and a tall root, need more memory than either.
- **Unchanged roots are not drawn or copied.**
- **A slow root still delays the others.** `onSlowFrame` names it.

Browser tests show 20 roots on one context, in Chromium, WebKit and Firefox.

**A host starts several roots much faster, and its copies cost almost nothing on the main
thread. It does not make frames cheaper.** Measured at revision `b0d4e36` on an Apple M3
with a 60 Hz display, in headless Chrome and WebKit, as the median of five runs:

| Roots and canvas pixels | Start, separate (ms) | Start, shared (ms) | Frame for each root, separate (ms) | Frame for each root, shared (ms) | Of that, the copy (ms) |
| ----------------------- | -------------------: | -----------------: | ---------------------------------: | -------------------------------: | ---------------------: |
| 1, 480×336              |              30 / 25 |            29 / 24 |                        0.41 / 1.20 |                      0.42 / 1.28 |          0.027 / 0.038 |
| 8, 480×336              |            119 / 124 |            33 / 33 |                        0.22 / 0.30 |                      0.24 / 0.30 |          0.014 / 0.005 |
| 20, 480×336             |            261 / 340 |            36 / 53 |                        0.16 / 0.21 |                      0.23 / 0.25 |          0.013 / 0.004 |
| 1, 2000×1400            |              29 / 29 |            29 / 28 |                        0.40 / 0.64 |                      0.44 / 0.70 |          0.028 / 0.028 |
| 4, 2000×1400            |              68 / 80 |            31 / 33 |                        0.26 / 0.40 |                      0.30 / 0.39 |          0.020 / 0.011 |

Each cell is Chrome / WebKit.

- **With separate contexts, 4 of the 20 canvases were blank** in both browsers. With a
  host, none were. The frame times for 20 separate roots include the blank ones, which
  draw nothing, so they look lower than they are.
- **Every other case kept 60 frames a second.** The 20 separate roots in WebKit took 17.1 ms
  for each frame.
- **The prototype's 1.3 to 2.3 ms for each copy in WebKit is gone.** It copied through image
  bitmaps. The packaged version draws one canvas on the other.
- **These are times on the main thread.** What a copy costs the graphics card was not
  measured. Phones, faster displays and Firefox were not measured either.

The raw results, for [Chrome](qualification/threading/shared-host-macos-chrome.json) and
[WebKit](qualification/threading/shared-host-macos-webkit.json), also have the cost of unchanged
roots. Since then, separate roots stopped drawing while nothing changes, so that
difference no longer applies.

## Repeat the measurements

Several roots with and without a host:

```sh
node tests/benchmarks/shared-host/measure.ts chrome results.json
node tests/benchmarks/shared-host/measure.ts webkit results.json
```

The packaged renderer, about a minute for each browser:

```sh
node tests/benchmarks/threading/package/measure.ts chrome results.json
node tests/benchmarks/threading/package/measure.ts webkit results.json
```

Text fields that move, from recordings of the screen. It needs the revision `598adaa`, where the browser
still drew them:

```sh
node tests/benchmarks/threading/package/fields.ts chrome results.json
node tests/benchmarks/threading/package/fields.ts webkit results.json
```

Tiles during a smooth scroll, and the system's input on a machine with an Android emulator
or X11:

```sh
node tests/benchmarks/threading/package/tiles.ts chrome results.json
node tests/devices/scroll.ts android
```

The prototype:

```sh
node tests/benchmarks/threading/compositor/measure.ts chrome results.json 3 motion
node tests/benchmarks/threading/compositor/measure.ts chrome results.json 3 fields
node tests/benchmarks/threading/compositor/measure.ts chrome results.json 3 rest
```

Each takes about a minute, adds to the same file and needs a quiet machine. The
build needs LLVM and a WASI library; [build.ts](../tests/benchmarks/threading/compositor/build.ts)
names the variables. Set `EGL` to an OpenGL ES library to include the native
program.

The text field over a real window on macOS. It needs a screen and the permission to record
it, and shows a small panel in a corner for about four minutes:

```sh
cmake -S tests/benchmarks/threading/window -B build/window -DCMAKE_BUILD_TYPE=Release
cmake --build build/window --target fields
build/window/fields path/to/libANGLE-shared.dylib results.json 3
```

The library is in the folder of Playwright's WebKit.
