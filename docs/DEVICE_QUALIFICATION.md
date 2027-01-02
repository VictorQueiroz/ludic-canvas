# Physical device qualification

Status: this protocol is ready to run; a physical iOS/Android and assistive
technology qualification campaign has not been completed. Do not interpret
automated browser results or the component catalogue's draw counters as device
certification or GPU timing measurements.

The current integration milestone is desktop-only. Physical phones are deferred,
and the operator has explicitly left VoiceOver qualification pending. These
scope decisions do not change the unqualified status of those targets.

Start reproducible acquisition at [/performance/](https://libraries.ludic-canvas.victorqueiroz.dev/performance/)
using [PERFORMANCE.md](PERFORMANCE.md). Retain its downloaded JSON alongside this
protocol's game, long-session and assistive-technology evidence. The lab does not
acquire heap/GPU memory or complete any absent physical-phone qualification.

[QUALIFICATION_RESULTS.md](QUALIFICATION_RESULTS.md) records the acquired desktop
benchmarks and active game session, plus remaining physical-phone, background,
memory-attribution and screen-reader work. A partial result must not be promoted
to a full device pass.

## Targets

| Target                      | Required evidence                                                                   |
| --------------------------- | ----------------------------------------------------------------------------------- |
| iPhone / Safari             | Hardware model, iOS/Safari version, touch, viewport changes, resume and VoiceOver   |
| Android / Chrome            | Hardware model, Android/Chrome version, touch, memory pressure, resume and TalkBack |
| Desktop integrated graphics | CPU/GPU, OS/browser versions, keyboard, high DPI, resizing and a 30-minute session  |
| Desktop screen reader       | Browser, reader/version, spoken labels, states, focus order and modal isolation     |

Record each target as **not run**, **passed**, **failed** or **partial**. A partial
result must identify the missing workload or evidence. Do not fill absent results
from emulation or infer results from another browser using the same engine.

## Automated device checks

`.github/workflows/devices.yml` runs these on hosted runners. Each job keeps a
`report.json` with the versions, every check and what was observed, and screenshots.
None of them fills a row of the table above: there is no physical phone, screen reader or
listener.

| Job                             | What it drives                                                                                                                                              |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Safari and Google Chrome, macOS | The installed browser with system keys: Japanese input, emoji, the clipboard, and destroying a root in the middle of a word. A plain field is the reference |
| Native macOS host               | The same on two windows of the native host                                                                                                                  |
| Chrome, Android emulator        | Taps, a drag and the keys of the on-screen keyboard, injected by `adb`                                                                                      |
| Renderers, Mac graphics         | The rendering specs in Chromium on Metal instead of software graphics                                                                                       |
| Timing verdicts, hosted runner  | This revision against the last release and against itself slowed by 4 ms, by the rules of [COMPARISONS.md](COMPARISONS.md)                                  |

Limits:

- The Android emulator draws in software and has no finger, so it says nothing about
  speed, memory pressure or how scrolling feels.
- The Macs are virtual. Safari there stalls for about 15 seconds when a page reads a
  canvas back, so its page uses canvas scrolling.
- Timing fails if the added 4 ms is not measured, or if the slowed build passes. The verdicts
  themselves are mostly inconclusive, because a shared runner is rarely steady enough. None
  of it is evidence about a player's hardware.

## Workloads

1. Open `/components/`. Exercise both roots independently: slider drag and
   cancellation, keyboard endpoints, disabled activation, tabs, nested dialogs,
   focus restoration and scrolling to the final inventory control. Repeat with
   larger text and reduced motion. Check spoken labels and checked/selected/value
   announcements, including whether background controls are excluded from a modal.
2. Play Orbital Relay from launch to delivery/replay. Test pause/resume, compact
   layout, cargo tabs and the manifest. Repeat resizing and scene switching.
3. Play Kestrel Survey through three samples and restart. Test camera controls,
   settings, modal site selection and terrain input around blocking panels.
4. Leave a representative game active for 30 minutes. Include repeated scene
   mount/unmount and background/resume cycles. Inspect listener, node, texture and
   heap growth after cleanup and a settled period; retain profiler evidence.
5. Test rotation, browser chrome expansion, device text preferences, high DPI,
   context loss/recovery where available, and failure to acquire WebGL. Record
   unavailable probes rather than treating them as successful.

## Measurements

### Desktop acquisition

The reproducible desktop runner uses an isolated installed-Chrome profile and a
fresh independent Kestrel Survey consumer of its pinned npm release:

```sh
npm run qualify:desktop -- --output build/qualification/desktop.json.gz
```

It verifies the registry artifact's integrity/release source, builds the consumer,
completes the three-site game through its controls, then acquires a 30-minute
session. Each minute exercises pause/resume and navigation. Every five minutes
it attempts a tab foreground switch, resizes the desktop viewport, destroys the
scene, checks mirror cleanup and mounts a fresh scene. The game keeps its normal
world renderer and motion settings.

[Playwright pages behave as focused pages](https://github.com/microsoft/playwright/blob/main/docs/src/pages.md#multiple-pages).
Calling `bringToFront()` alone does not establish page hiding. The runner retains
visibility events and only labels background/resume observed when both hidden
and visible states occur; absent events leave that qualification pending. Even
observed tab hiding is separate from OS suspend/resume.

The copied application is instrumented with a bounded frame buffer around
`ui.frame()` and an explicit mount/destroy bridge. The report records original and
instrumented source hashes, the acquisition script hash, source revision, package
integrity, hardware renderer, browser, viewport and settings. Unhandled errors
stop the acquisition. Short runs (`--seconds 30 --interval 5 --cycle 10`) only
validate the harness; they are recorded as `smoke-only`.

Checkpoints drain the frame buffer, force JavaScript GC, then acquire CDP heap and
DOM/listener counters plus OS-reported process RSS. Raw samples and any dropped
frame count are retained in gzip JSON with a SHA-256 checksum and screenshot.
GC and diagnostic acquisition affect timing. RSS contains shared mappings;
neither it nor the image-cache counter measures GPU allocations. A plateau in
these observations is not proof of leak freedom. No timing budget is assumed.
Physical-phone and screen-reader coverage remains separate.

Acquisition requires 512 MiB free before preparation, 256 MiB after the consumer
build, and 128 MiB at each checkpoint. Reports are staged before replacement so
a failed write preserves the last completed bytes. Resource cleanup also runs
after persistence errors. An interrupted report stays incomplete; use a new
output path for a fresh attempt and retain the interruption reason separately.

### Interpretation

Capture cold/warm startup, frame interval distributions, CPU time in layout/UI
submission, draw calls, uploaded texture bytes and browser-reported memory where
available. Report the sample duration, sample count, median/p95 and any long
frames. Describe the world renderer and scene size so the workload is reproducible.

Time around `ui.frame()` measures CPU elapsed time for layout and command
submission; it does not measure asynchronous GPU execution. Root `textureBytes`
reports the image cache, not total application/driver memory. Heap snapshots,
browser process memory and GPU allocations must be labeled separately.

Set performance budgets for an explicit device/workload before calling a result
acceptable. Retain the raw trace/JSON and screenshots with a checksum. Separate
measured behavior from a proposed explanation of stalls or growth.

## Result record

For each acquired result, save:

- Exact commit, npm version/integrity and deployment URL.
- Date, operator, hardware/OS/browser/reader versions and viewport/DPR.
- Workload, duration, settings and reproduction steps.
- Raw evidence paths/checksums, metrics and observed failures.
- Final status, remaining gaps and regression links.

The browser build gives screen readers nothing but the focused text field, so there is
no assistive-technology behavior to qualify until accessibility support returns.

## Virtualized collection cases

Exercise the 4,000-record regional archive in the 3D example and the collection
benchmark with both motion settings and increased text scale/explicit row heights.
Verify fast scrolling and distant jumps, disabled-item skipping, Home/End and
paging, controlled selection, modal focus return, item reorder/deletion and
viewport anchors. Test native touch scrolling, rotation
and background/resume on physical phones. Record a 30-minute session and actual
heap/process/GPU observations separately; an empty teardown check proves none
of those memory properties.
