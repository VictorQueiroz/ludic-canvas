# Multi-threaded rendering: design and measurements

**Status: proposed. Nothing here is implemented in the package, and no phase
starts before the maintainer approves this document.** Tracker:
[#88](https://github.com/VictorQueiroz/ludic-canvas/issues/88).

## Recommendation

**Do not make threading the default.** The measurements do not support it:

1. Moving only the drawing to a worker takes no measurable work off the page.
   React, layout, text and preparing the draw list are nearly all of the cost.
   Sending WebGL calls is about 0.4 ms of it. In exchange, the
   drawing can appear one frame later than the page around it.
2. Moving the whole application to a worker does help, in one case: it keeps
   animating while the page is busy. It delays input by up to a frame, doubles
   the download, and loses text editing, accessibility and native scrolling
   unless they are rebuilt across threads.
3. Shared memory was no faster than transferred buffers. It needs special
   response headers that break many embedded pages.
4. The largest gain needs no threads. Letting several roots share one context
   removes a real failure, where roots go blank, and most of the startup time.

So the proposed order is:

| Phase | Work                                                    | Default      | Issue                                                                              |
| ----- | ------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------- |
| 1     | Several roots share one context, fonts and frame loop   | Opt-in       | [#309](https://github.com/VictorQueiroz/ludic-canvas/issues/309)                   |
| 2     | Immutable frame and render executor in C++23, on native | Inline       | [#310](https://github.com/VictorQueiroz/ludic-canvas/issues/310)                   |
| 3     | A whole application in a worker                         | Opt-in       | [#311](https://github.com/VictorQueiroz/ludic-canvas/issues/311)                   |
| 4     | Editing, accessibility and scrolling for phase 3        | Undecided    | [#312](https://github.com/VictorQueiroz/ludic-canvas/issues/312)                   |
| –     | Change the default, or add shared memory                | Not proposed | Evidence stays in [#275](https://github.com/VictorQueiroz/ludic-canvas/issues/275) |

Each phase ships and reverts on its own. Phases 1, 2 and 3 do not depend on
each other. Phase 4 needs phase 3.

## What was measured

The [prototype](../tests/benchmarks/threading) is outside the published
package. It runs the same React application four ways:

| Mode     | On the page                           | In the worker                  |
| -------- | ------------------------------------- | ------------------------------ |
| `page`   | Everything, as today                  | Nothing                        |
| `replay` | React, layout, text, draw list        | Draws a transferred copy       |
| `shared` | The same                              | Draws from shared memory       |
| `worker` | Sends one message per simulated input | The application and everything |

Two workloads redraw on every frame: `telemetry` changes 240 text cells, and
`scroll` moves a list of 300 rows. The canvas is 2000 × 1400 pixels. Results
are from an Apple M3 with 8 cores and 8 GB, in headless Chrome 159 and
Playwright's WebKit 27.2. They are medians of each run's 60 frames, then of
three runs in Chrome. WebKit had two, and the summary takes the higher one.

[Raw results](qualification/threading) hold two complete acquisitions. The
tables show the second. In the first, the `shared` mode's page could overwrite a
frame while the worker copied it, so ignore its `shared` rows. The other modes
did not change between the two, and serve as a check on how much results vary.

### Frame time and input delay, in Chrome

Milliseconds. "Delay" is from the input until the frame's WebGL calls have been
sent. "Gap" is the time between drawn frames at the 95th percentile; 60 Hz is
16.7.

| Condition, `telemetry`               | Mode     | Page work | Worker work | Delay | Gap p95 |
| ------------------------------------ | -------- | --------: | ----------: | ----: | ------: |
| Quiet                                | `page`   |       3.3 |           – |   3.3 |    18.4 |
|                                      | `replay` |       3.3 |         0.4 |   3.6 |    18.0 |
|                                      | `shared` |       3.3 |         0.4 |   3.7 |    18.1 |
|                                      | `worker` |       0.0 |         3.3 |  20.0 |    18.5 |
| Page blocked 40 of every 100 ms      | `page`   |       3.1 |           – |   3.1 |    52.5 |
|                                      | `replay` |       3.4 |         0.4 |   3.8 |    53.4 |
|                                      | `shared` |       3.1 |         0.4 |   3.5 |    51.6 |
|                                      | `worker` |       0.0 |         3.2 |  19.3 |    36.2 |
| The same, application animates alone | `page`   |       3.2 |           – |     – |    51.2 |
|                                      | `replay` |       3.3 |         0.4 |     – |    52.1 |
|                                      | `shared` |       3.1 |         0.4 |     – |    53.3 |
|                                      | `worker` |         – |         3.2 |     – |    19.0 |
| Every core busy                      | `page`   |       3.0 |           – |   3.0 |    18.9 |
|                                      | `replay` |       2.9 |         0.5 |   4.2 |    23.0 |
|                                      | `shared` |       2.9 |         0.6 |   4.2 |    22.8 |
|                                      | `worker` |       0.0 |         3.1 |  20.3 |    19.2 |

The `worker` delay includes waiting for the worker's next animation frame.
Drawing as soon as a message arrives would shorten it, at the risk of drawing
twice in one refresh. A blocked page also cannot receive input, so no mode
improves the real delay in that case; the delay here starts when the page
handles the input.

WebKit agrees on a quiet machine and with a blocked page: when animating alone,
`worker` had gaps of 21 ms against 54 ms for `page`. With every core busy its
results varied too much to rank the modes. For `telemetry`, gaps were 87 ms for
`page` and 103 ms for `worker` in one acquisition, and 172 ms and 289 ms in the
other. No worker mode helped `telemetry` there.

### What the screen shows

Chrome's screen recording compared a number drawn in the canvas with the same
number set as ordinary page content in the same frame.

Recorded frames in which the canvas was one frame behind:

| Mode     | First acquisition | Second acquisition |
| -------- | ----------------: | -----------------: |
| `page`   |          0 of 120 |           0 of 120 |
| `replay` |        119 of 120 |         119 of 120 |
| `shared` |         Not valid |           2 of 121 |
| `worker` |         12 of 119 |         117 of 118 |

So a worker's drawing is sometimes in step and sometimes a frame late, and one
run does not predict the next. Each mode was recorded once per acquisition, so
this does not show that `shared` is reliably in step. Nothing in the browser
lets the page require it, except drawing on the page.

One frame is visible: DOM editors, native scrolling and any HTML placed over
the canvas would move before the drawing they belong to. The recorder samples
the composited page, not the display, so this is not a measurement of light
leaving the screen.

Pixels: `worker` matched `page` exactly. `replay` and `shared` differed by at
most 2 of 255 in fewer than 400 color values, from rounding commands to 32-bit
floats.

### Startup, memory and download

| Chrome, `telemetry`, ms  | `page` | `replay` | `shared` | `worker` |
| ------------------------ | -----: | -------: | -------: | -------: |
| Startup, quiet           |     23 |       52 |       50 |       41 |
| Startup, every core busy |     83 |       98 |      329 |      191 |

- **Download.** The prototype's page bundle is 130 KB compressed, and the
  worker's is another 126 KB because it holds the application, React and the
  library again. A worker that only draws needs about 9 KB. Fonts and
  `layout.wasm` are the same files either way.
- **Memory is inconclusive.** Chrome reported 23 MB for `page`, 15 MB for
  `replay` and 14 MB for `worker`. One sample each, without GPU memory, does
  not show that workers save memory.

### Several roots on one page

`Separate` is today's behavior. `Shared` uses one context, font texture and
layout module, and copies each finished picture to that root's own canvas.

| Roots | Mode     | Startup, Chrome / WebKit | Frame for all, Chrome / WebKit | Font textures | Blank roots |
| ----: | -------- | -----------------------: | -----------------------------: | ------------: | ----------: |
|     8 | Separate |             155 / 183 ms |                   20.8 / 22 ms |          8 MB |           0 |
|     8 | Shared   |               24 / 30 ms |                   22.8 / 35 ms |          1 MB |           0 |
|    20 | Separate |             456 / 435 ms |                   60.4 / 52 ms |         20 MB |       **4** |
|    20 | Shared   |               43 / 71 ms |                   57.0 / 77 ms |          1 MB |           0 |

Both browsers keep at most 16 contexts here and drop the oldest without asking.
Every root redrew on every frame, which is the worst case. Across both
acquisitions the copy cost at most 0.3 ms per root in Chrome, and 1.3 to 2.3 ms
in WebKit. Roots that are idle do not pay it.

When one of four roots threw, the other three kept drawing. When the shared
context was lost, all four stopped together, and creating a replacement took
9 ms in Chrome and 15 ms in WebKit.

### Limits of this evidence

One machine, two engines, no Firefox, no phone, and no visible window. The input
is simulated by the page. GPU time is not measured. The scene has text,
rectangles and borders only. Issue
[#275](https://github.com/VictorQueiroz/ludic-canvas/issues/275) stays open for
presentation on real displays, and
[#278](https://github.com/VictorQueiroz/ludic-canvas/issues/278) for matched
hardware. A slow phone, where 4 ms becomes 20 ms, could change the value of
phase 3. It would not change the result for `replay`, because the page would
keep the same share of the work.

## Answers

### Is it faster?

Not in general. `replay` and `shared` take no work off the page, and add delay
and startup time. `worker` is better only for motion while the page is blocked, and
worse for input, startup and download. See the tables above.

### What stays on the page's thread, and how does it stay in step?

**Phases 1 and 2 on the web:** everything stays, so nothing can drift apart.

**Phase 3:** the page keeps a small controller for the canvas element, its size
and pointer events. The rest runs in the worker. DOM editors, accessible
controls, selection and native scrolling are not available, because each needs
an answer during a DOM event:

- `preventDefault`, pointer capture and focus are decided while the event is
  dispatched (`src/runtime/input.ts`). A page cannot wait for a worker there.
- Controlled text fields expect React to commit before the DOM value is
  compared (`src/runtime/editing.ts`).
- Native scroll regions draw missing tiles and copy them in the same task
  (`src/browser/native-scroll.ts`). Through a worker, a fast scroll would show
  empty tiles.

Phase 4 would replace those answers with versioned messages and the last known
interactive areas. That is the most expensive part of the plan, and the reason
it is separate.

### Who owns Yoga and text measurement?

The thread that runs React. `measureText`, `onLayout` and Yoga's measure
callbacks need answers at once, and `ui.measureText()` is public and
synchronous. Splitting them from React would need either a blocking wait, which
browsers forbid on the page, or a breaking change. Helper threads for layout or
text are therefore rejected until a profile shows one very large layout as the
problem.

### What if the application supplies its own WebGL context?

It stays on the page and keeps today's path. A WebGL context cannot move
between threads, and the interface has to draw between the application's own
passes. Asking for a worker together with a context is an error, not a silent
fallback.

### One worker pool per page or per application? What about a crash?

No pool. A pool suits many small jobs, and here there is one long-lived owner
per graphics context. Phase 3 uses one worker per application, so an error or
an endless loop stops only that application. Applications that trust each other
can share a worker, the way roots share a host in phase 1.

The page notices `error` and `messageerror` events and a missed heartbeat. It
then ends the worker, creates a fresh canvas, because a transferred one cannot
be taken back, and starts again. After two failures it reports the error and
stops. State inside the worker is lost unless the application saves it.

### How are workers and Wasm packaged under strict security policies?

As files next to the module that uses them, loaded with
`new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })`. The
motion compositor already ships this way. No blob or inline workers. A page
needs `worker-src` and `script-src` for its own origin, `connect-src` for the
Wasm and fonts, and `'wasm-unsafe-eval'`, which layout already needs. A bundler
must see the application's worker entry, so the application writes that file.
Strict-policy tests are part of phase 3; this prototype did not run under one.

### Which browsers support each mode?

First versions, from
[MDN's compatibility data](https://github.com/mdn/browser-compat-data):

| Need                                      | Chrome | Firefox | Safari and iOS |
| ----------------------------------------- | -----: | ------: | -------------: |
| WebGL on `OffscreenCanvas` in a worker    |     69 |     105 |             17 |
| Animation frames in a worker              |     69 |      99 |           16.4 |
| Module workers                            |     80 |     114 |             15 |
| **Worker mode**, all of the above         | **80** | **114** |         **17** |
| Shared Wasm memory, with isolation        |     74 |      78 |           15.2 |
| Isolation with `credentialless` embedding |     96 |     119 |  Not supported |

Worker mode falls back to the page. Shared memory would fall back to worker
mode. Safari has no `credentialless`, so isolation there requires every
embedded resource to opt in. That is a cost for the application, not only for
this library. The prototype confirmed that `replay` and `worker` run without
isolation.

### What must move from TypeScript to C++, and in what order?

For the web, nothing: all four modes ran with today's TypeScript renderer. The
C++ work serves the native host, in this order:

1. The frame and executor contract, with an inline executor.
2. The `std::thread` executor for Skia.
3. The painter, only if [#134](https://github.com/VictorQueiroz/ludic-canvas/issues/134)
   finds a gain in moving it. React's thread keeps it until then.

The [C++23 mailbox](../tests/benchmarks/threading/executor) in the prototype
shows the boundary works. The producer never waits, the newest frame wins, and
a frame being drawn is never written. The same header passed 20,000 frames on
`std::thread`, under the thread sanitizer, and as WebAssembly in two Node
threads over shared memory. Publishing a 190 KB frame took about 4 µs. The
module is 1.2 KB compressed. Only the way a thread sleeps differs by platform:
the C++ library's version did not link for WebAssembly without its runtime, so
the platform supplies it.

## Design rules

- **Jobs and messages.** A commit produces an immutable frame with a root, a
  generation and a sequence number. Command buffers are borrowed today
  (`src/platform/commands.ts`), so handing one over always means a copy or a
  change of owner.
- **One thread per context.** Only the executor touches it.
- **The newest frame wins,** with at most one waiting. A queue would only add
  delay. Retained lists (version 2) depend on the previous frame, so they
  cannot be dropped; asynchronous executors use complete lists (version 1).
- **Resources travel as messages** with an id, a revision and an explicit
  release, ordered with frames. A texture handle means nothing on another
  thread.
- **No global active root.** A shared host is an object the application creates
  and passes in.
- **The mode is chosen once, at startup,** and reported with a reason, like the
  motion compositor's `threaded` field. A probe runs before the canvas is given
  away.
- **Presentation is not submission.** A worker reports that it sent a frame,
  never that a person saw it.

### Shared host, phase 1

The application creates the host and passes it to each `createUI` call. The host
owns the context, shaders, font textures, layout module and one frame loop.
Each root keeps its canvas, viewport, clip, input, focus, React tree and error
handler. The context draws one root at a time, and the finished picture is
handed to that root's canvas.

- **Context loss** affects every root at once. The host stops drawing, recovers
  once, and redraws all of them.
- **An application that throws** stops its own root. Its last picture stays, and
  the others continue.
- **A slow application** delays the others, because they share a thread. The
  host reports which root used the time. Real isolation needs phase 3.
- **Cost.** The copy makes a shared host the wrong choice for one root, or for a
  few roots that always redraw in WebKit. That is why it is opt-in.

## Rejected alternatives

| Alternative                                       | Why not                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Worker mode as the default                        | Loses editing, accessibility and native scrolling, and delays input                         |
| A worker that only draws                          | No page time saved, can be a frame late, no backdrop blur or inner glow in the command list |
| Shared memory                                     | Same speed as transferred buffers in this test, and needs isolation headers                 |
| Threaded Wasm for layout or text                  | Answers are needed synchronously, and the page may not block                                |
| One worker pool per page                          | There are no small independent jobs to share                                                |
| One canvas over the whole page for all roots      | Breaks stacking with the page's HTML, and scrolling between roots                           |
| Moving the renderer to C++ before the first phase | Adds a large change to a path that is not the bottleneck                                    |

## Risks

- **Two hosting models.** Phase 3 adds a second way to start an application, with
  fewer features. If few applications need it, it is a cost without a return.
- **Shared failure.** Phase 1 turns one lost context into a pause for every root.
- **WebKit memory.** CI already loses WebKit contexts
  ([#306](https://github.com/VictorQueiroz/ludic-canvas/issues/306)). One shared
  context may help; that is not tested.
- **Silent downgrades.** A fallback that nobody notices hides problems, so every
  mode reports what it chose and why.

## Decisions needed

| #   | Decision                                     | Recommendation                                                      |
| --- | -------------------------------------------- | ------------------------------------------------------------------- |
| 1   | Should worker rendering become the default?  | No. Keep one thread as the default                                  |
| 2   | Start with the shared host (phase 1)?        | Yes. It fixes roots going blank and has the largest measured gain   |
| 3   | Build the C++ executor for native (phase 2)? | Yes, with the inline executor as default until measured on the host |
| 4   | Build the worker host (phase 3)?             | Only with a real application that needs it. Otherwise wait          |
| 5   | Pursue shared memory?                        | No. Reopen if a profile shows copying as the cost                   |
| 6   | Drop the worker that only draws?             | Yes                                                                 |

## Repeat the measurements

```sh
node tests/benchmarks/threading/measure.ts chrome results.json
node tests/benchmarks/threading/measure.ts webkit results.json 2
node tests/benchmarks/threading/executor/check.ts
```

The first two take about three minutes each and need a quiet machine. The third
needs LLVM and a WASI library with threads; its header names the variables.
