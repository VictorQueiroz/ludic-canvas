# Session handoff — 2027-01-02

## 2027-01-02 Published 0.21.0

| State        | Revision                                                             |
| ------------ | -------------------------------------------------------------------- |
| npm `latest` | 0.21.0, tag and `gitHead` `1065a22e1ec8c5f9e97291ba1f96790884783a3d` |
| Website      | Not deployed again, and not checked against 0.21.0                   |

- **0.19.0 and 0.20.0 were never published.** A changeset reached `main` after their version commit was prepared, so the
  workflow prepared another version instead of publishing. 0.21.0 contains both. Before merging the release pull
  request, check that the merged tree has no changeset left, and leave auto-merge off.
- **Release verifier.** It passed for the tag, registry metadata, tarball and the standalone survey. Provenance was read
  as metadata; its signature was not checked.
- **Published consumers.** The counter, both starters and the survey passed in development and production in headless
  Chromium on macOS, at 0.21.0. Firefox, WebKit and a rollback were not tried with the published package.

## 2027-01-01 Published 0.18.0, rollback and live site

Three revisions, recorded separately:

| State         | Revision                                                                        |
| ------------- | ------------------------------------------------------------------------------- |
| npm `latest`  | 0.18.0, tag and `gitHead` `8430d482c2af000f23e71dcf58e88824d1aef435`            |
| Website       | `308f10ef235a5ef4b0580df02377afaa65b34f5f`, showing 0.18.0                      |
| Not published | `ec55958`, which draws large borders with less GPU work. It awaits a release PR |

- **Same bytes.** Packing a clean build of the tag gave the published tarball exactly:
  1,295,256 bytes, SHA-256 `c0137e42c19b9bcb422119f8c848cfbe69f092a425f676459b542f2ed24672e9`.
- **Release verifier.** It passed for the tag, registry metadata, tarball, the standalone survey and
  six live pages. It had failed before, because the survey still pinned 0.16.0. Provenance was read
  as metadata; its signature was not checked.
- **Rollback.** One copy of the survey went from 0.18.0 to the 0.16.0 lock and back. Each step ran
  `npm ci`, a production build and the game in Chromium: it started, paused, moved focus into the
  panel and resumed, without page errors.
- **Published consumers.** The counter, both starters and the survey passed in development and
  production in Chromium, at 0.18.0 and at 0.16.0.

All of this ran on Linux with software graphics.

## 2026-12-31 Published 0.16.0

npm `latest` is 0.16.0. Its tag and `gitHead` are `15108ef6994638fa5dcefdec7f7facb2efbd390b`.
The release verifier passed for the tag, registry metadata, tarball integrity
(1,214,578 bytes) and the standalone survey, which now pins this version.

Rollback was rehearsed in a clean copy of the survey: 0.16.0, back to the previous 0.10.2
lock, then 0.16.0 again. Each step ran `npm ci` and a production build. Both 0.16.0 builds
had the same JavaScript checksum. This covers installing and building, not browser behavior.

The website still shows 0.15.0, from commit `dc41e37`. Its deployment job stops at the Vercel
sign-in until the team adds the policy described in [RELEASING.md](RELEASING.md). The live
site has not been checked against 0.16.0.

## 2026-12-31 UTF-8 documents

`createDocument` owns long text as UTF-8 rows ([guide](app/guide/virtualization.tsx),
[API](https://libraries.ludic-canvas.victorqueiroz.dev/api/#createDocument), [tests](../tests/document.test.ts), including 4,000 seeded
edits against an array of strings). Browser workers and native hosts remain unqualified.

Node 24.22.1, seven alternating trials after two warmups, 30,000 distinct rows of about 120 bytes.
Median retained heap and external memory after GC, MiB: Latin 4.12 as one batch, 4.27 appended a
row at a time, 4.12 as strings; Burmese 4.12, 4.27 and 3.20. A slice of the whole document took
about 41 ms (Latin) and 26 ms (Burmese) where joining strings took 1 to 2 ms. The store keeps long
text out of the JavaScript heap. It does not make it smaller.

`DocText` shows a row ([source](../src/doc-text.tsx), [tests](../tests/doc-text.test.tsx)). Browser
selection across rows that are not mounted remains the application's work.

## 2026-12-31 Measured reading lists

[VirtualFlow](VIRTUALIZATION.md#measured-reading-content) was added beside `VirtualList`.
The [Yoga and index tests](../tests/virtual-flow.test.tsx) include a simulated native
driver, not a browser compositor. The [browser specs](../tests/browser/virtual-flow.spec.ts)
passed in installed Chrome on macOS, in desktop and emulated mobile projects. Firefox,
WebKit and physical devices were not run locally: verify native drag and momentum there
before qualification.

## 2026-11-06 Kestrel dialog stacking fix

The Collection dialog and Regional archive had native scroll tiles behind the
positioned UI canvas. The browser root now keeps its owned overlay at the canvas's
computed z-index; caller-owned containers keep application-controlled stacking.
See [the red-first qualification record](KESTREL_DIALOG_FIX.md) for five initial
failures, rendered-pixel coverage, pointer/scroll checks and retained startup or
instrumentation failures.

The fix and its patch changeset are isolated from uncommitted CSS adapter and
onboarding work. PR preparation uses default-branch source `c5ced8e` (0.10.2),
which includes retained rendering changes made after the original `f7e7347`
acquisition. Publication and deployed revision remain separate from PR review
and merge state. The older release and qualification snapshots below are retained.

Revalidation on that base passes 25 targeted browser cases across all five
projects without retries, all 152 unit tests with one worker, normal/portable
typechecks, documentation generation/build, public audit, packed consumers,
formatting and package dry run. Hosted CI and Codex review are separate gates.

## 2026-11-04 retained rendering release

Published `ludic-canvas@0.10.2`; tag and registry gitHead both identify
`303347b7b02716e0da0cc9f07107bcdde385db38`. The standalone example now pins
that exact registry artifact. The release verifier passed at consumer pin
`04c0cd5a5e8685800613f0bf293ab881913804b4`: tag, gitHead, downloaded SHA-512
integrity, provenance metadata, clean independent installation, both font
atlases, production build and public page version badges. Provenance metadata
presence is not cryptographic attestation verification. The local report is
`build/verification/0.10.2/render-cache-release.json`.

The implementation caches vector limits until full invalidation, reuses text
style lookup keys and retains UI vertices in separate 4 MiB CPU snapshot and GPU
vertex budgets. Viewports share those budgets; older viewport entries use a
recency list and persistent eviction cursors. Oversized frames preserve reusable
subsets and stream overflow. Teardown releases retained data and GPU buffers.

All 152 unit tests, both type checks, docs/public audit, packed consumers,
formatting and package dry run pass. Native-scroll/vector checks pass locally.
The full hosted matrix passed at reviewed head `1419ddf` in
[CI 41888458965](https://github.com/VictorQueiroz/ludic-canvas/actions/runs/41888458965),
and the publication matrix passed at the release commit in
[Release 41892903806](https://github.com/VictorQueiroz/ludic-canvas/actions/runs/41892903806).
Codex review findings about oversized-frame churn and eviction complexity were
reproduced and fixed before [PR #43](https://github.com/VictorQueiroz/ludic-canvas/pull/43)
merged. New regressions check unchanged uploads, viewport isolation, bounded
retention, linear eviction work and teardown.

The initial local full browser run had 512 passes, 21 skips and seven failures;
all seven passed in a headed single-worker rerun. The final native-scroll/vector
subset had 20 passes and one expected desktop touch skip. These correctness
checks do not establish hardware speedups or physical-device qualification.
Historical acquisition reports below remain unchanged and do not measure this
patch.

This is a dated evidence snapshot, not a live release dashboard. Start in the
`ludic-canvas` checkout, read [AGENTS.md](../AGENTS.md) and
[CONTRIBUTING.md](../CONTRIBUTING.md), then refresh Git status/origin/main, npm
dist-tags and the canonical deployment before making current-state claims.
Preserve unrelated edits and original acquisition bytes/checksums.

## Native browser scrolling release preparation

The user accepted the prototype's native tile appearance and requested standard
release preparation, with a readiness report before committing/pushing. The
integration on `feat/native-scroll-release`, now based on `d3751b1`,
adds automatic native tile presentation to supported browser ScrollArea and
VirtualList surfaces, explicit auto/canvas/native modes and root-local counters.
It reuses the mounted tree, context/fonts/resources and application frame loop.
Unsupported layouts retain canvas presentation; portable hosts remain separate.
A minor changeset prepares 0.10.0; package metadata is still 0.9.0. This new SDK
integration has not been published or deployed. The user has authorized its PR,
with prototype PR 38 reviewed and merged before the release-integration PR.

[PR 38](https://github.com/VictorQueiroz/ludic-canvas/pull/38) is now merged as
`d3751b12ccce677eb651da0efb9efa3bff227d68`, after Codex reviewed `dffa243`
without further findings and all 12 CI jobs passed. Its back-cache lifecycle
finding was fixed, reacted to, replied to and resolved. The initial Linux touch
synthesizer failures are addressed by explicit trusted CDP touch events.
[PR 39](https://github.com/VictorQueiroz/ludic-canvas/pull/39) contains the SDK
integration and control/vector fixes, rebased onto that merged main. The SDK
touch test now shares the validated touch helper. Fresh PR checks and Codex
review must complete on its updated head before merge.

Integration feedback has also produced two independently reproduced SDK fixes:
document button CSS can no longer resize/transform native control mirrors, and
SVG contain/cover fitting uses logical source dimensions with browser-normalized
rasterization. Stable-identifier replacement is documented and tested through
the existing resolver/invalidation API. See [the integration record](INTEGRATION_FIXES.md).
Fresh package/type/docs/public/packed-consumer gates pass with 145 unit tests.
The final complete browser sweep passes 494 tests with 21 explicit skips and no
retries. All 12 independent packed browser consumers pass, along with native
build/contracts, formatting and pack checks. The final geometry reset preserves
inherited visibility during context loss; a catalogue readiness wait fixes an
Escape/next-root sequencing race. The record preserves failing-before and
interrupted-run evidence. Changesets still selects 0.10.0 from the combined
minor/patch changesets. The user has requested commit/push, Codex review and both
merges in that order. No package was published or new deployment made.

Read [the release preparation record](NATIVE_SCROLL_RELEASE.md) for failing-before
regressions, corrected anchoring/cache behavior, final local gates and remaining
delivery. User feedback did not specify a device/browser/version, so detailed
physical qualification remains incomplete. The prior prototype preview below
does not contain the new SDK integration.

Earlier scrolling-only preparation passed package/type/docs/public/packed-consumer gates, 144
unit tests, formatting/pack checks, native build/contracts and all 12 independent
browser-consumer checks. The complete 500-case browser matrix has 479 passes and
21 explicit skips across the initial sweep and affected-case rerun; the record
preserves the initial 27 test-assumption failures and their corrected assertions.
No retries were used. Changesets confirms the planned 0.10.0 minor. There are no
dangling registered worktrees at preparation time. Refresh live PR state before
resuming delivery; the following experiment sections preserve earlier snapshots.

## Earlier native browser scrolling experiment

The approved first milestone is on `feat/native-scroll-prototype`, based on
`c3917f1`. `/native-scroll/` compares browser-scrolled canvas tiles, the existing
canvas ScrollArea and a DOM reference. It changes documentation/experiment
tooling only; the published SDK and scroll API remain unchanged.

See [the prototype record](NATIVE_SCROLL_PROTOTYPE.md) for rendering, ownership,
the initial React-commit readiness failure and its fix, software evidence and
physical iPhone test instructions. Focused browser checks passed 16 tests with
four explicit touch-injection skips; phone momentum/presentation evaluation is
pending. Five diagnostic-download checks and full package validation (142 unit
tests plus type/docs/public-audit/packed-consumer gates) also passed.
[Draft PR 38](https://github.com/VictorQueiroz/ludic-canvas/pull/38) is open.
The [initial phone preview](https://ludic-canvas-258jgah6d-victorqueiroz.vercel.app/native-scroll/)
is READY from `d3876aa` and passed hosted startup/jump/selection checks. Its
embedded revision has a `-dirty` marker; the build-time changes have not been
attributed. See the record for its immutable deployment identity. Physical
iPhone evaluation is pending; the SDK API has not been expanded or released.

## Repository formatting and commit hook

[PR 37](https://github.com/VictorQueiroz/ludic-canvas/pull/37) targets `main` from
`chore/project-prettier-hooks`, starting at merged PR 35 (`e7cc645`).
Prettier now checks the repository from its root, with generated font assets,
generated documentation and immutable performance acquisitions excluded. The
repository-wide write pass found the authored files already formatted. Husky
installs a lint-staged pre-commit hook after the existing package build; CI,
production and non-Git installations skip hook setup.

Actual commits in a temporary repository verified formatting with a spaced
filename, preservation of partially staged edits and ignored/unsupported files,
and commit rejection with staged-input restoration after a syntax error. CI and
production hook-install skips also passed. `npm run format:check`, `npm run check`
(140 unit tests plus package/type/docs/packed-consumer checks) and
`npm pack --dry-run` passed. The package excludes hook files. Hosted PR checks
and Codex review are pending at preparation time. No package release or
deployment is requested by this tooling change. The older milestone sections
below retain their historical state; PR 35 has since merged.

## Portable core and macOS proof — PR 35, unreleased

The approved first portability milestone is implemented on `feat/portable-runtime`
from `ec57f47`. It adds portable layout/rendering/input/host boundaries, a shared
browser/macOS example, and a standalone Hermes/native-Yoga/Skia-Metal host with
AppKit editing and accessibility. A minor changeset is pending; local package
metadata remains 0.8.0. This work did not publish or deploy a new artifact.

PR preparation in `30d1f48` adds the `native-macos` CI job and regression fixes
for portable scheduling cleanup, rejected drawing-command state, reentrant
surface disposal and native exception lifetime. A detached checkout with empty
native caches built and passed the native contracts. Final local checks passed
113 unit tests, package/type/docs gates, native contracts and AppKit error/quit
checks. The hosted native job subsequently passed a cold build and a cache-hit
build in the PR checks.
The branch is now pushed and [PR 35](https://github.com/VictorQueiroz/ludic-canvas/pull/35)
is open. Codex reviewed `a940bb5` and identified native password-type changes
and focus restoration after window reactivation. Both have failing-before and
passing-after AppKit regressions in the review follow-up. The new control test
uses real AppKit editors and injected window notifications; physical application
switching is not established by it. Native build, behavioral/rendering contracts
and all AppKit control/error tests passed locally after the fixes. Codex reviewed
`c75f432` without further findings; all nine CI jobs passed, including 392 browser
tests with 13 explicit skips and 16 independent-consumer checks.

The CI follow-up preserves the ruleset's `browser` and `checks / browser`
contexts as always-evaluated aggregates. A reusable workflow runs the test
matrix once; the PR wrapper checks its conclusion and explicit success output.
Only allowlisted prose-only PRs can exclude browser/native work, with package
checks retained. All other changes and all release runs select the full matrix.
Required skips, missing results, cancellation and planning failures block the
gate. The updated workflow still needs its hosted check-name verification and
fresh Codex review before merging; refresh the PR's live state.

The original milestone's `npm run check` passed 111 unit tests and package/type/docs/consumer gates. The
complete browser suite passed 387 tests with 13 existing explicit skips and no
retries in its final run. Native raster operations, Hermes/WASM behavioral/layout
comparison and actual AppKit smoke checks passed. Command-Q released all native
layout/node/surface ownership before VM shutdown without an application hook.

Use [PORTABILITY.md](PORTABILITY.md) for build instructions and contracts, and
[PORTABILITY_RESULTS.md](PORTABILITY_RESULTS.md) for source/artifact identities,
failed attempts, corrections and evidence limits. Native support is experimental;
Android, iOS, Windows and Linux hosts are future milestones.

## Wheel and world input 0.8

The implementation adds `onWheel`/`UIWheelEvent`, native-field wheel callbacks,
and `UIRoot.isPointerOverUI` with a generic map-and-sidebar example at `/input/`.
The [input verification record](INPUT_ROUTING.md) records source identity,
the reproduced missing API, 62 focused browser passes, three explicit mobile
WebKit wheel-injection skips and the earlier test/acquisition failures.

[ludic-canvas 0.8.0](https://www.npmjs.com/package/ludic-canvas/v/0.8.0) is published
and npm latest. Implementation PR 32 merged as `59d1ba8`; release PR 33 merged
as `64660902d8748211e83d33763c7f173d77fce82c`, matching tag v0.8.0 and npm gitHead.
The downloaded 829,164-byte tarball matched registry integrity. Both standalone
examples now pin this artifact. The independent registry consumer and fresh
npm-installed map/sidebar interactions passed, including teardown.

The complete local suite and implementation CI each passed 382 browser tests
with 13 explicit skips and no retries. Package/type/unit/docs/packed-consumer
checks passed. The publishing workflow also passed its complete check matrix.
Vercel reported the canonical production alias READY at the release commit;
the live 0.8.0 example passed both routing arrangements and a 320-pixel layout.

See [the 0.8.0 release verification record](RELEASE_0_8_0.md) for identities,
source checksum, registry-availability attempts and evidence limits. This
documentation/consumer-pin follow-up leaves SDK source unchanged; a subsequent
deployment can legitimately have a later documentation commit than npm gitHead.

## Published native editing 0.7.0

[ludic-canvas 0.7.0](https://www.npmjs.com/package/ludic-canvas/v/0.7.0) is published
and npm latest. [Release PR 30](https://github.com/VictorQueiroz/ludic-canvas/pull/30)
merged as `b0c9beaca76cf72e17d824af463e27a684abb991`; tag v0.7.0 and npm gitHead
match that commit. The actual 828,230-byte registry tarball matched its SHA-512
integrity. Provenance metadata was inspected; cryptographic signature validation
was not performed. Both standalone examples now pin the exact release.

The [release verification record](RELEASE_0_7_0.md) distinguishes implementation,
publication and deployment identity. It includes full CI, independent registry
consumer/build verification and actual npm-installed native-field interaction.
The production catalogue served 0.7.0 and passed editing, focus-return and value
persistence checks. One unchanged WebKit typography diagnostic case passed on
retry in the publishing workflow. The consumer follow-up also passed all eight
CI jobs with a WebKit survey retry while waiting for navigation controls.
Separate local survey startup/resize failures remain unresolved and have not
been attributed to the editor bridge.
The refreshed 0.7.0/Vite 7.3.7 StackBlitz counter rendered and passed click/Enter
activation after import/preview reloads; its acquisition limits are in the record.

Read [NATIVE_EDITING.md](NATIVE_EDITING.md) for the contract and limits. Use fields
in topmost forms/dialogs; arbitrary DOM/canvas interleaving is unsupported. Native
fonts are separate from atlases. Real CJK IME, physical phone keyboards and
screen readers remain unqualified. The VoiceOver attempt produced no usable
feedback and its original off state was restored.

The following package/deployment and desktop acquisition sections preserve the
earlier 0.6.0 snapshot. They are not the publication record for 0.7.0.

## Package, delivery and deployment

- Published package: [ludic-canvas 0.6.0](https://www.npmjs.com/package/ludic-canvas/v/0.6.0).
  Registry latest remained 0.6.0 during this session.
- Release tag and npm `gitHead`:
  [327cc48f280d393241f2772cdca6370c06d76a4a](https://github.com/VictorQueiroz/ludic-canvas/commit/327cc48f280d393241f2772cdca6370c06d76a4a).
  The actual 821,884-byte registry tarball matched its SHA-512 integrity and tag.
  Provenance was inspected as metadata, not independently signature-validated.
- Delivery is tracked in [PR 28](https://github.com/VictorQueiroz/ludic-canvas/pull/28).
  That earlier milestone changed examples, documentation and verification tooling;
  its SDK `src/` matched 0.6.0. The unreleased implementation above now changes SDK
  behavior and requires a future minor publication.
- Before publication of this PR, the canonical alias was verified on Vercel as
  READY, production, source `39424d09d5e2dea90f01a431721a92899f742d1f`.
  The preview for `7195d99c7a7317835c0d38dba6efa93807fff3fe` was READY and its
  guide served the StackBlitz link. Refresh the canonical alias after merge;
  this pre-publication snapshot does not claim the preview was production.
- Canonical site: <https://libraries.ludic-canvas.victorqueiroz.dev>.
  Existing Git integration owns preview/production deployment; no new pipeline
  or authentication setup was introduced.

Routine releases use Changesets version PRs and GitHub OIDC. Read
[RELEASING.md](RELEASING.md); repeat login/bootstrap only when owner setup actually
needs repair. Use `npm run verify:release` for publication verification.

## Consumer integration

The [minimal counter](../examples/first-interface) pins Vite 7.3.5 and published
npm 0.6.0. Use the fresh
[StackBlitz fork](https://stackblitz.com/fork/github/VictorQueiroz/ludic-canvas/tree/main/examples/first-interface?file=src/main.tsx)
after publication to main; old imported snapshots can remain stale.
[INTEGRATION.md](INTEGRATION.md) records the asset/prebundle configuration and the
Vite 8 Rolldown WASI failure observed in WebContainers.

[CI run 40855210387](https://github.com/VictorQueiroz/ludic-canvas/actions/runs/40855210387)
passed all jobs at source `7195d99`: 105 unit tests plus package/type/docs/CLI
checks on Linux/macOS/Windows, existing browser contracts, four independent
packed consumers on Chromium/Firefox/native macOS WebKit, and registry consumers
on Chromium. Every consumer exercises development startup, actual binary
WASM/font acquisition, interaction, production build and preview. CI rendering
is correctness evidence; it is not physical-phone or hardware timing evidence.

A clean-checkout sample type collision was fixed by using `vite.config.mjs` for
its separate Vite 7 toolchain. Firefox consumers use the existing headed
Xvfb/Mesa setup after headless CI could not acquire WebGL. SDK startup deadlines
and runtime behavior were not changed.

## Desktop acquisition

The operator narrowed this campaign to desktop and explicitly left VoiceOver
pending. The complete three-site Kestrel Survey passed using the pinned registry
artifact on Apple M3 / 8 GiB / macOS 26.6.2 / installed Chrome 156.0.8078.73 /
ANGLE Metal. Clean acquisition source was `7195d99`; its SDK matches the release.

The active session acquired 1,803.099 seconds, thirty mounted intervals, six
resize/destroy/remount cycles and final destruction. There were zero unhandled
browser errors, zero dropped frame samples and zero mirrors after all seven
checked destructions. Post-destroy heap increased from 6.325 to 7.112 MiB and
DOM nodes from 38 to 44, while listeners stayed at 28. No retaining-path
attribution was acquired, so leak freedom is not established.

[Original reports, checksums, screenshot and acquisition notes](public/performance/desktop-session-m3-chrome-2026-10-29/README.md)
include the interrupted ENOSPC attempt and the completed active session. Preserve
their bytes. The recorder now guards disk headroom and stages checkpoint writes;
an injected partial-write/ENOSPC regression preserves the previous report.

Playwright tab activation produced no hidden/visible events, so actual
background/resume remains unqualified. The recorder now labels that coverage
from observed events. Read [QUALIFICATION_RESULTS.md](QUALIFICATION_RESULTS.md)
and [DEVICE_QUALIFICATION.md](DEVICE_QUALIFICATION.md) before further acquisition.

Historical matched collection results and diagnostic trace remain under
[collections-m3-chrome-2026-10-27](public/performance/collections-m3-chrome-2026-10-27/README.md).
Their measured source `802b0d7` also matches SDK 0.6.0. Use
[PERFORMANCE.md](PERFORMANCE.md) before comparing workloads or timing claims.

## Outstanding work and next bounded task

Physical iPhone/Android are deferred; VoiceOver remains pending by request.
Actual tab background/recovery, OS suspend/resume, complete Orbital Relay and
catalogue hardware coverage, GPU allocations and the observed post-destroy
heap/node growth are unqualified. A useful next desktop diagnostic is a separate
repeated teardown acquisition with heap snapshots and retaining paths, preserving
this run as the original observation rather than attributing the growth by guess.

Linux WPE intermittently stalled in a second `WebAssembly.instantiate()` in the
historical qualification run. Native macOS WebKit coverage does not fix or qualify
that port. Earlier context-loss retries and the responsive-control test race
remain documented in the qualification record.

Shaping/bidi/graphemes, variable-height collections and interactive grids remain
design work. Native text entry is implemented but unreleased; its hardware and
assistive-technology qualification remains outstanding. The acquired collection budget was met by
windowing; select further optimizations from a relevant profile.
