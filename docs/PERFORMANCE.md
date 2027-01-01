# Reproducible performance evidence

Open [/performance/](https://libraries.ludic-canvas.victorqueiroz.dev/performance/)
or run `npm run dev` and visit that route. Enter a hardware model, sample count
and optional positive CPU/frame-interval p95 budgets before starting. Keep the
tab foregrounded and download the JSON after completion. A hidden tab, context
loss, abort or renderer error invalidates the run; incomplete runs do not produce
a completed report. Use Stop to cancel and release the root.

## Workload contract, version 1

All workloads use application-driven `ui.frame()`, explicit canvas scroll presentation, reduced motion and a DPR cap of 2. Canvas mode preserves the historical workload contract after automatic browser-native scrolling was added. Existing acquired bytes and checksums are unchanged; these results do not measure native tile copying or compositor scrolling. They share two independent registrations of the bundled Barlow atlas: an ASCII
primary metric subset and a Latin-1 fallback. This deliberately exercises fallback
texture routing while keeping the fixture small and licensed. No world renderer
runs. Text content and focus targets are deterministic; there is no random input.

| Workload          | Size              | Behavior                                                                     |
| ----------------- | ----------------- | ---------------------------------------------------------------------------- |
| static-hud        | 96 cards          | Nested panels, paired labels and fill bars                                   |
| telemetry         | 48 cards          | Commit new values every six requested frames                                 |
| inventory-scroll  | 400 retained rows | Focus deterministic items to reveal distant rows                             |
| responsive-layout | 96 cards          | Alternate requested canvas width between 360/960 CSS pixels every six frames |

Requested widths are constrained by the container on narrow displays. Record the
actual dimensions and DPR from the report, rather than assuming 960 pixels.
Each workload gets 20 warmup frames and 120 acquired frames by default. Five
create/render/destroy cycles follow; each checks for leftover accessibility
surfaces. Change `workloadVersion` whenever workload contents or measurement
semantics change, and compare only matching versions/configurations.

## Measurements and limits

- `cpuFrameMs` wraps `ui.frame()`: Yoga, host-tree traversal, painting, text field
  synchronization and WebGL submission. React commits occur outside this timer.
- `renderToCommitMs` spans `render()` to a layout effect. It includes scheduler
  latency; it is not isolated React execution time. The initial commit is included.
- `frameIntervalMs` contains consecutive acquired requestAnimationFrame timestamp
  differences. It includes intervening work and browser scheduling. For N frame
  samples, there are N-1 intervals. It does not confirm that frames were presented.
- No GPU timer, `gl.finish()`, heap profiler or process-memory acquisition is used.
  CPU timing does not measure asynchronous GPU execution. Zero remaining surfaces
  proves the checked surface was removed, not that every resource was reclaimed.
- `initializationMs` measures root creation with the current browser cache state.
  It excludes initial module download/evaluation and is not a cold-start metric.
- Raw samples are retained in milliseconds. Percentiles use nearest rank. Timing
  precision depends on browser privacy settings and timer resolution.
- A budget is `not-set` unless supplied explicitly before acquisition. Timing
  thresholds are device/workload choices; there is no universal FPS claim.

The report includes package version, repository-source revision, workload version,
user agent, GPU renderer, operator-supplied hardware label, viewport, actual canvas
dimensions, run configuration and execution mode. `-dirty` revisions must be
accompanied by a saved patch and its hash for reproducibility. Repository source
can differ from the registry package carrying the same version number.

Save the original JSON and a SHA-256 checksum, profiler traces and screenshots
with the matching inputs. In a source checkout, `shasum -a 256 report.json` records
the acquired file's hash. Compare traces before attributing stalls to a subsystem.

## Dense rectangle uploads

The WebGL renderer can split a `RectBatch` of at least 128 entries out of
the mixed draw stream. It uses WebGL 2 instancing or WebGL 1 with both
`ANGLE_instanced_arrays` and `OES_vertex_array_object`. Smaller runs and
unsupported contexts continue to use indexed quads.

Each visible instance occupies 44 bytes instead of four 72-byte vertices.
The corners share one static 32-byte buffer. This reduces full uploads, not
necessarily draw calls: adjacent mixed primitives can require separate draws.
Unchanged batches still reuse their buffers. The upload and pixel contracts
are tested in `tests/render-cache.test.ts` and `tests/browser/webgl.spec.ts`;
the historical workloads above do not measure this path.

## Compared with the DOM

The goal is an interface at least as fast as the same one in native elements.
`npm run compare:dom` measures that. It draws one interface twice, as React DOM elements and
with this library, builds both for production, and gives each run a browser of its own. Both use the same
boxes, font, text and updates. Each scene runs 120 frames: nothing changing, 96 cards changing every
frame, a list of 400 rows scrolling 12 pixels a frame, the surface changing width every
frame, and the list mounting every ten frames.

- `main` is all work on the page's main thread, from Chromium's `TaskDuration`. It counts
  style and layout against the DOM, and everything the library does against the canvas.
- `page` and `gpu` are processor time of those two processes, and `all` adds the rest.
  In software rendering, `gpu` is mostly the processor drawing pixels, so it says
  nothing about a graphics card.
- `interval` is the time between frames. It does not confirm that they were presented.

`--surfaces dom,blank,webgl2` adds a canvas of the same size that only clears itself in every frame. That is what the
browser takes to show a changing canvas, whatever is drawn on it.

On 2027-01-01, with Chromium's SwiftShader in a four-processor Linux container, five runs of 100 frames
at 1280 × 720 gave these medians in milliseconds per frame:

| Scene  | `main`, DOM | `main`, WebGL 2 | `all`, DOM | `all`, WebGL 2 | `all`, blank canvas |
| ------ | ----------: | --------------: | ---------: | -------------: | ------------------: |
| idle   |         0.2 |             0.3 |        0.7 |            0.6 |                21.9 |
| update |         3.6 |             5.9 |       41.8 |           38.1 |                21.2 |
| scroll |         0.4 |             2.1 |       19.1 |           31.4 |                20.9 |
| resize |         1.7 |            12.5 |       44.8 |           44.8 |                35.6 |
| mount  |         2.0 |             2.5 |        7.6 |           10.1 |                21.1 |

WebGL 1 was within 1 ms everywhere. Idle, updates and resizing cost no more processor time in total than the DOM.

- Scrolling costs more, but 21 of its 31 ms are the browser showing a canvas at all. A
  graphics card does that work elsewhere, and has not been measured.
- Mounting used to cost about 23 ms, because a new scroll thumb kept the surface drawing for the half second
  before it fades. It now rests for that time.
- Resizing holds up the main thread because setting `canvas.width` waits until the last picture has been drawn,
  which here the processor does. Without that one draw call the wait fell from 18 to 4 ms.

On the main thread the canvas is behind in every scene. Runs on this shared machine varied by up to a third
between acquisitions.
Programmatic scrolling of the DOM measures the page's work, not the browser's own
threaded scrolling, which a busy page does not hold up.

## Scrolling the painted guide

On 2027-01-01 `/guide/` was profiled at `38ab9b2`, the revision then in production, on Linux with
Chromium's SwiftShader. A synthesized 2,400 px/s wheel gesture scrolled a 1440 × 900 page at a device
scale of 2. Linux `perf`, a Chromium trace and its process CPU times agreed that fragment shading was
the largest cost: script took 4 ms of an 83 ms frame, and limiting drawing to one pixel removed 55 of 77 ms.

Each scrolled frame shaded 1.6 to 1.9 times the viewport. One viewport of that was the page color painted
over a clear to the same color. Large code borders added up to 0.32, nearly all of it in their empty middle.
Without both, a frame shades 0.43 to 0.58 of the viewport.

| Median of three alternating runs | Before  | After   |
| -------------------------------- | ------- | ------- |
| Frames per second                | 13.6    | 21.2    |
| Median frame interval            | 83.3 ms | 50.0 ms |
| GPU process CPU per frame        | 81.4 ms | 48.1 ms |

The machine had no GPU, so these times rank costs and do not predict a real device. About 22 ms of each
frame is the software compositor, which remains even when the page draws nothing. The canvas is still
redrawn for every scrolled frame: with a CPU slowed four times, script alone took about 20 ms.

## Drawing on the page or in the worker

The lab can also run with the [compositor](THREADING.md) drawing in its worker. It refuses to run if the worker
is not available, so a fallback is never measured by mistake. On a quiet machine with the display on:

```sh
LUDIC_BENCHMARK_LABEL='verified hardware / OS model' LUDIC_BENCHMARK_SUITE=hud-v1 \
LUDIC_BENCHMARK_PAIRED=1 LUDIC_BENCHMARK_RUNS=5 npm run test:performance
node tools/qualification/paired-drawing.ts build/benchmarks/DIRECTORY 60
```

Each block holds one run of WebGL 2 on the page and one of the worker, and the order alternates. React, layout
and painting stay on the page in both. So this compares the page's work per frame, not the smoothness of motion
while the page is busy.

[Two attempts on an Apple M3](public/performance/paired-hud-m3-chrome-2027-01-01/README.md) were inconclusive. Frames
came later than the rules allow for a 60 Hz display, for both ways, so neither was shown to be faster.

## Opt-in frame profiles

Pass `profile: true` to `createUI` to obtain `frame.profile` on drawn frames. It
reports wall-clock layout calculation, layout reading/tree traversal, painting/GL
submission, scroll synchronization/React window commits and input/accessibility synchronization in milliseconds, plus mounted
nodes, nodes visited for painting and submitted quads. These stages do not isolate
GPU execution or browser rendering. React commits scheduled outside `frame()` are
excluded; synchronous virtual-window commits inside `frame()` are included in
`scrollCommitMs`. `layoutPasses` counts actual layout calculations. Stable and paint-only
frames can report zero: built-in layout backends reuse relative boxes until a
layout input changes. Scroll synchronization, painting and hit testing still run.
A portable layout backend must opt in with `canReuseLayout` to skip calculations.
Suspended frames have no profile.
The feature is root-local and disabled by default; disabled frames do not acquire
stage timestamps or allocate a profile object.

For native scrolling, `paintMs` includes tile replay and copy calls, while
`scrollCommitMs` includes presentation planning, geometry measurement and any
virtual-window commits. Submitted quads and root draw calls include replay.
`frame().nativeScroll` separately reports regions, tiles, estimated RGBA bytes,
copied tiles and `copyCallMs`. These counters exclude browser/GPU allocation
overhead; the copy timer does not establish GPU completion or visible delivery.
Use matched workloads with the same scroll mode and raster budget for comparisons.

The browser harness accepts `ludicPerformance.run({ profile: true })` and preserves
each frame's profile in the downloaded JSON. Compare matching profiling modes;
instrumentation introduces overhead. Use a browser Performance trace alongside
these coarse stages before selecting a renderer optimization.

## Automated and physical qualification

The page also offers `collections-v1`: matched retained and virtualized lists at
400 and 4,000 items, followed by a 40,000-item virtualized scalability probe. The
last probe has no retained comparator. Matching pairs share content, fonts, row
geometry, padding, dimensions and scroll commands. Offsets advance 12 CSS pixels
per requested frame and jump to distant regions every 30 frames. Commands precede
the frame timer, so synchronous window commits are included. Actual offsets are
checked and saved. This suite has `workloadVersion: collections-1`; do not compare
its timings directly with the original focus-driven workload version 1.

Repeat timing acquisition with profiling disabled, alternating forward/reverse
order. A separate profiled run can identify expensive stages. The proposed 4 ms
CPU frame-call p95 allocation is an operator-supplied reference-device budget;
it is not a universal device guarantee or a statement that frames were presented.

For an isolated installed-Chrome acquisition with three unprofiled repetitions
and no budget or profiling, use:

```sh
LUDIC_BENCHMARK_LABEL='verified hardware / OS model' \
LUDIC_BENCHMARK_SUITE=hud-v1 npm run test:performance
```

Omit the suite variable to run collections-v1. Only after a budget is agreed,
set `LUDIC_BENCHMARK_CPU_P95_MS` for a shared CPU limit where applicable.
Add `LUDIC_BENCHMARK_TRACE=1` only to diagnose a regression.

The acquisition configuration runs one headed browser, uses no software-GPU flags,
requires a clean source revision and rejects reported software rendering. It saves
raw JSON, checksums, a screenshot and a gzip Chrome trace under `build/benchmarks/`.
Tracing/profile overhead makes the diagnostic run unsuitable for budget acceptance.
The browser gets an isolated profile; it does not attach to a user's authenticated
session. Keep its tab visible. A failure is incomplete evidence; inspect retained
artifacts before repeating. `LUDIC_BENCHMARK_RUNS` and `LUDIC_BENCHMARK_FRAMES` can
override the repetition/sample counts; record those changes with the results.

`npm run test:browser` runs a short, eight-sample structural smoke test per browser
configuration, checks report completeness/cleanup and attaches the JSON to the
browser report. It exercises cancellation and the downloadable evidence file.
CI deliberately leaves timing budgets unset. Software GPU CI and mobile viewport
emulation provide correctness evidence only.

Physical runs also require the workloads in [DEVICE_QUALIFICATION.md](DEVICE_QUALIFICATION.md):
the catalogue, both complete game integrations, touch/keyboard and assistive
technology, background/resume, rotation and a 30-minute session with memory traces.
This microbenchmark supplies none of the absent physical-phone or screen-reader
results. Publish passed, failed, partial and not-run states separately.

## Reference report schema 2

Use the schema, suite, workload version, order, path, environment, dimensions,
warmup and sample counts as comparison keys. Do not pool earlier reports with
schema 2: collecting the trace adds work outside the timed call. The browser
reference requires WebGL 1 (no automatic fallback), runs TypeScript on the main
thread with Yoga Wasm, and uses direct calls. Record a device label separately
from the observed GPU string. Missing hardware information is not a hardware
qualification.

Root 0 runs the workload sequence; each lifecycle probe creates a fresh,
numbered root. Frame IDs increase across measured workloads within one run.
Join each frame to its raw CPU sample, dimensions and optional profile by
position within the workload. Inputs identify the next measured call or null
when there is none. The initial commit precedes warmup and has no measured
frame ID. Commit observations count explicit harness renders, not internal
React work. Replay warmup using the same versioned workload and settings.

Frame start, return and input times are window performance timestamps in ms.
The rAF timestamp describes scheduling, not the time of display. GPU completion
and display feedback are unavailable; never substitute CPU return or join
unrelated clock domains. Texture bytes count only the root's texture cache.
Stage metrics (including layout, readback and scroll commit) are not collected
during qualification. Use profiling only for a separate regression diagnosis;
never substitute a diagnostic report for an unprofiled run.

### Replaying matched HUD evidence

For a stable 60 Hz Radeon 680M acquisition, retain the raw hud-v1 reports.
A runs file is an array of records with block (0–4), requested and actual
cell, backend, isolation flag, refreshHz and report. Pin the control and
candidate revisions and record run order at acquisition. From the checkout:

```sh
node tools/qualification/check-hud.ts runs.json NEW_DIR CONTROL_SHA HEAD_SHA ts-main wasm-main
```

Each invocation requires a new directory; it never promotes a baseline.
Archive the bytes, comparison and replay command together. Repeat for
ts-worker vs wasm-worker and main vs worker within each runtime. This
classifies **only CPU p95 and frame intervals**. Missing observations,
failed acquisitions or noisy controls cannot pass. Exit 2 means inconclusive;
exit 1 means a regression or invalid input. Only a result explicitly marked
for profiling warrants a diagnostic run. Do not count it as a sample.
Review pairing, execution order, correctness, startup, input, memory, bridge
traffic, size and platform coverage separately before any adoption decision.
Hosted CI runs the deterministic classifier fixtures, not hardware timing.

Use the exact schema v2 path fields: implementation `typescript` or
`wasm`, thread `main` or `worker`, and the recorded backend (e.g.
`webgl1`), device and isolation. A fallback cannot stand in for the
requested cell. Compare the complete ordered sequence of measured
width, height and DPR for each workload, not just the window viewport.
