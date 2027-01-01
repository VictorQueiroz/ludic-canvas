# Native runtime evaluation: retain the reference

**Decision for [#134](https://github.com/VictorQueiroz/ludic-canvas/issues/134):
do not switch defaults.** The [approved rules](COMPARISONS.md) keep TypeScript
when a comparison is missing or inconclusive, and every cell that could support a
switch is missing. This is not a finding that TypeScript is faster. Counts below
describe correctness checks, not performance samples.

## Outcome by milestone, 2027-01-01

The TypeScript renderer stays the default and the fallback for every part.

| Milestone                                                                           | Evidence                                                                                                                                                                                                                                                                                                                                                    | Decision                                                                               |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [#99](https://github.com/VictorQueiroz/ludic-canvas/issues/99) Input, accessibility | [Second pointer model](../tests/pointer-model.test.tsx), [routing](../tests/browser/input.spec.ts), [scrolling](../tests/browser/scroll.spec.ts), [keyboard reveal](../tests/browser/keyboard-reveal.spec.ts), [semantics](../tests/native-semantics.test.ts), [editing](../tests/browser/editing.spec.ts), [selection](../tests/browser/selection.spec.ts) | Keep input, focus and editors on the page's thread and accessibility with the platform |
| [#100](https://github.com/VictorQueiroz/ludic-canvas/issues/100) Qualification      | [Installed engine against TypeScript](../tools/engine/differential.ts) with a seeded mismatch, [every scene by renderer and thread](../tests/browser/graphics-matrix.ts), [regression, pass and inconclusive rules](../tests/paired-hud.test.ts)                                                                                                            | Keep TypeScript. No hardware comparison supports a switch                              |
| [#101](https://github.com/VictorQueiroz/ludic-canvas/issues/101) Migration, release | [Packed and published consumers](../tests/consumers/startup.spec.ts), [package contents](../tools/test-package.mjs), [runtime guide](app/guide/runtime-choice.tsx), [0.18.0 and its rollback](SESSION_HANDOFF.md)                                                                                                                                           | Ship the optional parts switched off. A default change needs its own approval          |

**Not tested.** These stay open and no result above covers them:

- VoiceOver, other screen readers and real input methods, in
  [#277](https://github.com/VictorQueiroz/ludic-canvas/issues/277). A person has to listen and type.
- Radeon 680M in five paired blocks, a constrained Android phone and a 120 Hz display, in
  [#278](https://github.com/VictorQueiroz/ludic-canvas/issues/278). Two attempts on an Apple M3, comparing drawing on
  the page with drawing in the worker, were [inconclusive](public/performance/paired-hud-m3-chrome-2027-01-01/README.md).
- Touch on a physical screen and a real on-screen keyboard. Tests use emulated touch and a simulated inset.
- Renderer comparisons on real graphics hardware or outside Chromium. They ran on software graphics.
- Drawing, input and semantics inside the installed engine, which has no functions for them.

Lost WebGL contexts in WebKit's tests came from Playwright's trace screencast, not from the
library ([#306](https://github.com/VictorQueiroz/ludic-canvas/issues/306)): it held 4.4 GB of
graphics memory where the same tests without it held 0.1 GB. Traces there now omit it.

## Browser matrix

The same availability applies to static HUD, telemetry, inventory scroll
and responsive layout. [Raw control reports](public/performance/hud-680m-chrome-2026-12-30/)
are for 9450e62a, Radeon 680M at 60 Hz, Chrome 159. They are three reference
acquisitions, **not** five paired blocks.

| Target                 | A: TS main     | B: TS worker   | C: Wasm main | D: Wasm worker |
| ---------------------- | -------------- | -------------- | ------------ | -------------- |
| 680M                   | Reference only | No matched HUD | Mirror only  | No matched HUD |
| Low-end Android, 60 Hz | Missing        | Missing        | Missing      | Missing        |
| 120 Hz hardware        | Missing        | Missing        | Missing      | Missing        |

A dedicated motion scene is not the full HUD. A mirror still pays for the
authoritative TypeScript path. Neither qualifies as a replacement cell.
C−A, D−B, B−A, D−C and the interaction are unavailable. Startup, input,
memory, boundary traffic, layout, paint and presentation cannot be assigned
a zero cost. No matched regression has triggered diagnostic profiling.

| Subsystem                  | Decision                                                  | Evidence required to revisit                                                                                                                                      |
| -------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| React, layout and geometry | Retain TS with Yoga Wasm; keep commit mirroring opt-in    | #109–112: compare authoritative layouts and both directions of traffic, including fallback and teardown                                                           |
| Paint, input and motion    | Retain the reference renderer and local mixed transitions | #113–122, #129–131: qualify retained replay, acknowledged bases, visible hit order, recovery, editors and assistive technology together                           |
| Graphics                   | Keep the existing selection and precision policy          | #124–125: stable hardware distribution; AMD precision probe had exact pixels but control spread above 15% twice. Software lacked f16; device loss excluded NVIDIA |
| Text                       | Retain offline atlases; advanced shaping only on request  | #126–128: qualify editing and script coverage separately. The consumer probe emitted 444,394 Wasm bytes plus a 109,428-byte example face on opt-in                |
| Platform host              | Keep experimental                                         | #131, #133: real AppKit, IME and screen reader evidence separate from browser emulation                                                                           |

## Evidence boundaries

Local integration 597ba7f3cb72a5294d03848114b0b6f7361b1ab0 passed 1,238
unit tests and three installed-package Chrome checks. Its local npm pack
was 1,178,396 bytes (3,062,305 unpacked); the optional reactor was 205,627
bytes, 82,464 with gzip -9n. Neither is a matched mandatory bundle delta.
The archive is not a registry release. The optional engine consumer tested
off → missing → wrong ABI → on → off across page loads in development and
production preview. The last load rendered without fetching the reactor.

Follow-up local integration d8435cf086701bdafc73d20c2668a1ee772d5967:
host, WASI and sanitizer contracts passed. Chrome 159 on Arch Linux with
SwiftShader, desktop and mobile emulation: 139 passed, 19 skipped, 12
failed before navigation completed. Traces showed connection refused on
6174: the local invocation started only the fixture server. Repeating just
native-scroll.spec.ts with the configured docs server gave 11 passes and
one touch-only skip. The other exclusions were project-specific elastic
scroll, touch, selection and WebGPU cases. No test deadlines or SDK behavior
changed. These local integration commits are not published release refs.

To repeat on the integrated candidate, use both configured servers, installed
Chrome and one worker. Retain failure traces. Select commit-bridge, range-pixels,
presented, typography, shaping, motion, webgpu, webgpu-precision, runtime,
input, selection-parity, elastic-scroll, scroll and native-scroll specs.
The motion check in [#271](https://github.com/VictorQueiroz/ludic-canvas/pull/271)
requires identical dimensions and every decoded channel byte at 0, 200 and
400 ms. It checks one local and three worker lifetimes in the same document.
Do not apply that tolerance to other adapters without fixture-specific review.
Rerun on the final integrated revision; results from independent PR heads
cannot establish a qualified package.

## Reconstructing the local evidence

Use [the historical recipe](qualification/reconstruct.sh) from a full clone
with origin pointing to this repository, Git identity configured, GNU sed,
Node 26, CMake and Clang (set CXX=clang++ if not named clang++-18). Run `bash docs/qualification/reconstruct.sh`.
It fetches pinned review commits, builds in a new detached worktree and
checks both **tree** IDs; local merge commit IDs will differ. The first tree
is the first parent of the final octopus merge. Do not substitute this
documentation branch or later PR tips.

[Original case results](qualification/intchrome2.txt) and
[docs-server retry](qualification/scroll-retry.log.txt) retain the individual
Playwright result lines, not private traces. From the final worktree run:

```sh
node_modules/.bin/playwright test --project=chromium --project=mobile-chromium \
  commit-bridge.spec.ts range-pixels.spec.ts presented.spec.ts typography.spec.ts \
  shaping.spec.ts motion.spec.ts webgpu.spec.ts webgpu-precision.spec.ts \
  runtime.spec.ts input.spec.ts selection-parity.spec.ts scroll.spec.ts \
  --trace retain-on-failure --workers=1
```

Use a local config override setting both launchOptions.executablePath values
to the installed Chrome binary, preserving launch arguments. The original
invocation used fixture port 6176 and omitted the second server. The unanchored
scroll selector also selects elastic-scroll and native-scroll. The retry used
only native-scroll.spec.ts and the production preview on 6174. Keep both
servers for replay rather than deliberately reproducing the navigation error.
