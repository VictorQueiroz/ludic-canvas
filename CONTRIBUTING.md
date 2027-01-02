# Contributing

Start in this repository's Git root and verify that `origin` points to
`VictorQueiroz/ludic-canvas`. Use `.nvmrc` and the Node support in `package.json`.
Development and CI default to Node.js 26 LTS; the package supports Node.js 24 and newer. Native compilation is optional for ordinary TypeScript work:
the repository includes the layout reactor and portable font compiler.

```sh
npm ci
npm run dev
```

`npm ci` also installs the Husky pre-commit hook. Each commit runs Prettier on
staged files through lint-staged, which restores unstaged edits in partially
staged files afterward. Hook installation is skipped in CI, production installs
and directories without Git metadata; `HUSKY=0` explicitly disables it.

Run `npm run format` to format all supported files across the repository, or
`npm run format:check` to check them without writing. Both commands and the hook
respect `.gitignore` and `.prettierignore`. Generated font assets, generated
documentation and original performance acquisitions remain excluded.

### Checked types and awaited promises

`npm run build && npm run lint` runs type-aware oxlint over the repository with
no warnings allowed. It rejects:

- non-null assertions (`value!`), assertions that erase a type (`as any`,
  `as unknown`) and any use of a value typed `any`;
- promises that are not awaited, returned or handled, including `void promise`.

Narrow with a runtime check instead: `present(value, what)` states an invariant,
and `tests/support/narrow.ts` has `exactly` and `nth` for test data. Do not add
suppression comments. The rules are in `.oxlintrc.json` and `tools/lint/`, with
regressions in `tests/lint-rules.test.mjs`. Lint the whole repository; a subset
lacks the types of the files left out and reports false errors.

Where a boundary has no types of its own, they are generated from its contract.
Run `npm run types:generate` after changing the font schema, the native host
interface or the browser test harness. `npm run types:check` fails when a
generated file is stale. `npm run check` runs all of these, and the Verify jobs
run it on every platform, so a violation blocks the pull request.

Keep unrelated changes intact. An isolated worktree is useful when another task
is active in the checkout. Use only servers, temporary directories and processes
created for your task when cleaning up.

## Source map

| Area                          | Maintained source                                                       |
| ----------------------------- | ----------------------------------------------------------------------- |
| Public API and renderer       | `src/`, with exports in `src/index.ts`                                  |
| Yoga bridge and binary builds | `src/wasm/`, `native/`, `tools/toolchain/`, `CMakeLists.txt`            |
| Font and initializer CLI      | `cli/`, `tools/fontgen/`, `font-atlas.schema.json`                      |
| Guide and other pages         | `docs/app/`: React components that Vite renders to HTML                 |
| API reference                 | Emitted `dist/*.d.ts`, read by `docs/app/reference.ts`                  |
| Interactive website           | `docs/`, including the play gallery and performance lab                 |
| Documentation rendering       | `docs/canvas/`: reads each rendered page and paints it with the library |
| Independent 3D consumer       | `examples/kestrel-survey/`                                              |
| Release verification          | `tools/release/verify.mjs`, [release procedure](docs/RELEASING.md)      |

The library owns composition, layout, rendering and interaction. Application
models, engine adapters, art and persistence stay outside it. Examples consume
public exports; the website aliases those exports to the current checkout.
The independent example's manifest and lockfile select its registry package.
TextInput and TextArea are drawn on the canvas, with their glyphs from the
browser's 2D canvas; one invisible input per root receives the typing. See
[the editing contract](docs/NATIVE_EDITING.md) before changing synchronization,
composition, focus or layering.

The experimental portable core and macOS host are described in
[PORTABILITY.md](docs/PORTABILITY.md), and the C++23 services and adapters they move
towards in [PLATFORM.md](docs/PLATFORM.md). `npm run typecheck` checks both the normal
project and portable entry points without DOM libs. Native changes also require
`npm run native:build` and `npm run native:test` on macOS, plus host interaction
evidence. Preserve the separation between native contract tests and actual
platform/editor/device qualification.
The `native-macos` CI job builds and tests on macOS 26 ARM64, including
`npm run native:test:host` and the compositor's host, which need a logged-in macOS GUI session when you
run it yourself. It covers actual AppKit controls with injected window
notifications; it does not qualify physical application switching or IME use.
The `native-linux` job builds the GTK host and tests it on a virtual display, with real X events and an
accessibility client. [PORTABILITY.md](docs/PORTABILITY.md#the-linux-host) says what it cannot show.
The `native-windows` job builds ANGLE with `npm run native:angle` and runs the compositor's drawing tests with it.
It also builds the Windows host and tests it with real input events and a UI Automation client.
[PORTABILITY.md](docs/PORTABILITY.md#the-windows-host) says what it cannot show.

First-party C++ and Objective-C++ target C++23 and compile with
`-Wall -Wextra -pedantic -Werror`. Pass each new target to `lc_strict_warnings`
from `cmake/Warnings.cmake`, and keep dependencies behind `SYSTEM` includes or
`-w`. `npm run lint:cpp` runs clang-tidy over every CMake project the machine can
configure and prints the ones it skips; name projects to require them, for
example `npm run lint:cpp -- engine`. It needs CMake and Python 3, and installs
the version pinned in `tools/cpp/requirements.txt` under `.toolchain/`. Any
finding fails. Fix the code first: a `NOLINT` names its check and gives a reason,
and a check disabled in `.clang-tidy` is explained there. The Linux `verify` job
gates the engine, layout, font compiler and shaping sources; `native-macos` gates
`native/portable`.

Edits to `native/engine`, `native/layout`, `native/runtime` or `native/compositor` can change the
shipped modules even when behavior is the same. `native/engine/check.sh` compares
`assets/engine.wasm` byte for byte. The engine sets `-ffp-contract=off` because its
motion samples must round as the TypeScript reference does on every architecture.

On Linux x86-64, run `bash tools/ci/check-wasm.sh` after the engine check. It uses
the same verified WASI SDK for Clang, wasm-ld and the sysroot. On relevant PRs
and every release, CI compares two clean builds before checking the packaged
bytes. If the package differs, review the run's `wasm-reference` artifact, copy
`layout.wasm`, `fontgen.wasm`, `compositor.wasm` and `fontgen-provenance.json`
together into `assets/` and rerun verification.

## Documentation changes

The website is a React and TypeScript application in `docs/app/`. Each guide section
is a component in `guide/`, every other page is one in `pages/`, and `routes.tsx`
lists them. `<Code>` highlights an example and gives it a copy control. Public API
comments and types in `src/` become the API reference. Vite renders the pages while
it builds or serves the site, so no HTML is committed:

```sh
npm run dev
npm run docs:build
```

Most of a page stays as rendered. Its live parts, such as the demo, the game gallery
and the performance lab, are components in `interactive/`. The page's script hydrates
each with `hydrate()` and loads the demo itself once the page is shown.

`npm run dev` shows an edited page at once. After an edit in `src/`, run `npm run
build` to refresh the API reference. `npm run lint:docs` runs ESLint over the
website: React's rules, accessible markup and common mistakes. `tests/docs.test.tsx`
covers the rendered pages.

The website is painted by Ludic Canvas. `docs/canvas/source.ts` reads the rendered
HTML, `look.ts` holds its appearance and `page.tsx` lays it out. The HTML stays in
place, transparent, for links, controls, selection, find-in-page, scrolling and
assistive technology, and is the visible page for print, forced colors and browsers
without WebGL. A new kind of element therefore needs a rule in `look.ts` as well as
markup. Browser tests that measure the page wait for `html.painted`.

Edit Markdown documents directly. Link substantial procedures from `AGENTS.md`
instead of keeping parallel copies. Update [ROADMAP.md](ROADMAP.md) when a
milestone ships, and keep acquired evidence separate from future plans.

Original files under `docs/public/performance/` are immutable acquisition records.
Keep their original bytes and sibling checksums; run formatting on authored
Markdown and source files rather than raw reports. A corrected analysis can
reference the original record without rewriting it.

## Validation

Choose focused checks while developing. For a runtime regression, first acquire
a failing unit/browser contract that observes the affected behavior. Verify the
fix and related ownership, focus or cleanup paths. A documentation-only edit does
not require new runtime tests or another hardware benchmark.

The release gates are:

```sh
npm run check
npm run format:check
npm pack --dry-run
npm run test:browser
```

`check` builds the package, checks types, runs unit regressions, builds the
website, audits public/distribution boundaries and verifies packed consumers.
The packed-consumer test deliberately substitutes the local tarball. Use
`npm run verify:release` to test the committed consumer against an actual npm
publication; the two checks establish different facts.

`npm run test:consumer` additionally runs independently installed projects through
development startup, asset fetches, interaction, build and preview. Use
`LUDIC_CONSUMER_PACKAGE=registry` for the exact release pinned by the minimal
example. See [the configuration matrix](docs/INTEGRATION.md). Actual desktop
memory acquisition uses `npm run qualify:desktop` and the
[device protocol](docs/DEVICE_QUALIFICATION.md).

For a focused browser test, install the required engine and select its project:

```sh
npx playwright install chromium
npm run test:browser -- --project=chromium --workers=1 -g 'regional archive'
```

See [the reusable CI workflow](.github/workflows/ci.yml) for the current matrix and
deadlines. Linux Chromium/Firefox jobs use a digest-pinned official Playwright
image with browsers, native dependencies and Xvfb. Update its version and digest
together with `@playwright/test`. Safari-oriented WebKit jobs use native macOS;
the Linux WPE result remains a separate qualification limit. Native-focus tests
run with one worker per isolated browser job.

### Required CI checks

The [PR workflow](.github/workflows/check.yml) starts for every pull request,
merge group and manual run. The repository ruleset blocks a merge into `main` until
each of these checks has passed:

| Check                                                                     | Covers                                          |
| ------------------------------------------------------------------------- | ----------------------------------------------- |
| `browser`, `checks / browser`                                             | All applicable package, browser and native jobs |
| `analyze (javascript-typescript)`, `analyze (c-cpp)`, `analyze (actions)` | The CodeQL analysis ran                         |
| `CodeQL`                                                                  | The analysis found no new security problem      |
| `announce`, `report`                                                      | The pull request's CI report                    |

Keep these names. A check that is renamed or removed blocks every pull request until
the ruleset changes too, so change both together. A new job in the CI workflow needs no
change to the ruleset, because `checks / browser` covers it.

The reusable workflow plans the work, runs the selected groups, and evaluates
their results in an unconditional final job. The PR wrapper verifies both the
reusable workflow's successful conclusion and its explicit aggregate output.
Tests execute once; the two summaries do not duplicate the matrix.

Only PRs changing exclusively root Markdown, `docs/*.md` or `.changeset/*.md`
can skip browser and native groups. Package/type/unit/docs/format checks still
run on Linux, macOS and Windows. Code, generated pages, assets, configuration,
unknown paths, empty diffs and unavailable comparison data select the full suite.
Change detection uses the entire PR diff and includes deleted files and both
sides of renames. Release, merge-group and manual runs always select the full
suite, regardless of changed paths.

Skipped work is acceptable only when the plan explicitly marks that group
inapplicable. A required skip, missing result, failure, cancellation, invalid plan
or failed planner fails the aggregate. Summaries record each group's requirement
and actual result; excluded work is not described as tested. Keep applicability
conditions at job level, not workflow-level path filters. If a workflow cannot
start at all, required checks must continue to block merging.

Browser tests are split across runners rather than across workers: headed focus and
pointer capture need a display to themselves. Each Linux project has four shards, and
the installed-package tests have their own jobs. GitHub runs at most five macOS jobs at
once for the whole account, so WebKit has two shards per project; adding more only
moves the wait into the queue. Shards split by test count, not by time. If one job falls
well behind the others, compare the job times in the pull request's report.

A comment on the pull request shows the latest run: tests per browser and system,
each check, WebAssembly and download sizes, retries and failures. It is updated in
place when a run starts and finishes, and a newer commit cancels the run before it.
Jobs record their numbers under `build/ci/`: `tools/ci/gate.ts` wraps a command
without changing its result, and `tools/ci/report.ts` renders the files. Give a new
gate a name through `gate.ts` and it appears in the report. If only the comment failed,
run that job again. Pull requests from forks get the same report as the run's summary.

These gates also run on Linux and block merging:

| Gate                                                        | Run it locally                                             |
| ----------------------------------------------------------- | ---------------------------------------------------------- |
| Workflow syntax and security                                | `bash tools/ci/workflows.sh`                               |
| Performance records match their checksums and never change  | `node tools/ci/integrity.ts evidence`                      |
| Browser image matches Playwright                            | `node tools/ci/integrity.ts image`                         |
| Font atlases, font compiler and generated pages are current | `node tools/ci/integrity.ts generated` after committing    |
| Internal links                                              | `node tools/ci/links.ts` after `npm run docs:build`        |
| Package metadata and types                                  | `npx publint --strict` and `npm run test:types`            |
| Public type changes have a changeset                        | `node tools/ci/api.ts <base> <head>` after `npm run build` |

If a declaration changed but no application can notice, `npx changeset --empty`
records that decision. `node tools/ci/audit.ts` fails only for high or critical
advisories in what the package installs; the report lists the others. CodeQL runs
separately and is not required.

The policy and CLI regressions run with `npm test -- tests/ci-policy.test.mjs`.
When changing CI, also run `bash tools/ci/workflows.sh` and verify the exact check names and
results on the pull request. Changes to the group inventory must update the
planner, aggregate dependencies and policy tests together.

### Device checks

The `Devices` workflow drives installed browsers with the system's own input, which
Playwright cannot do. It runs on pull requests that change `src`, the native host or the checks, every
Tuesday and on request. It is not required for a merge, because the system software on the
runners changes without notice. Look at a failure before merging all the same.
[DEVICE_QUALIFICATION.md](docs/DEVICE_QUALIFICATION.md#automated-device-checks) says what
each job covers and what it does not. The macOS scripts change system settings, so run
them only on a hosted runner.

### Browser readiness and failure triage

- Wait for semantic evidence that the target layout or modal has committed.
  The archive contract waits for the compact site picker and removal of desktop
  tabs before pressing Collection. The label alone exists in both layouts.
- Keep entrance/motion coverage explicit. A reduced-motion scene-switching test
  does not establish animated startup correctness.
- Identify the failing phase: CI image/dependency setup, test `beforeEach`, module
  fetch/instantiation, atlas decode/upload, React/layout commit or interaction.
  Preserve the initial error, screenshot, browser/OS and exact source revision.
- Use the retained Playwright trace and narrowly scoped diagnostics before
  choosing a fix. A world-context-loss state, an unresolved WASM promise and a
  missing control after resize require different investigations.
- WebKit traces have no film strip. Recording it makes the GPU process keep memory
  after each test, until a page loses its WebGL context. Actions, page snapshots,
  console, network and the failure screenshot are still there. Do not pass
  `--trace on` to a long WebKit run on macOS, because it turns the film strip back on.
- Record passes after retry as such. Document changes to ports, timing or test
  conditions and retain unresolved causes; a successful alternative environment
  does not establish a fix in the original one.

### Performance and device evidence

Use [PERFORMANCE.md](docs/PERFORMANCE.md) for matched workloads, profiling modes,
budgets, source identity and original reports. Use
[DEVICE_QUALIFICATION.md](docs/DEVICE_QUALIFICATION.md) for physical phones,
assistive technology and long sessions. Record acquired results in
[QUALIFICATION_RESULTS.md](docs/QUALIFICATION_RESULTS.md).

The reference collection budget is device/workload-specific. Keep unprofiled
acceptance runs separate from traced diagnostics. UI frame-call time does not
measure asynchronous GPU execution or complete-game performance; teardown surface
counts do not establish memory reclamation. Retain passed, failed, partial and
not-run states separately.

## Releases and handoff

Follow [RELEASING.md](docs/RELEASING.md) for changesets, trusted publishing,
registry verification and deployment identity. Publication follows the user's
requested scope; documentation or a skill does not grant release authorization.

Before handing work over, update the dated [session handoff](docs/SESSION_HANDOFF.md)
with verified state, evidence links and outstanding work. Keep changing versions,
SHAs, deployments and measurements there or in their evidence records; keep
permanent rules focused on stable contracts.

## Sampling motion without a browser

Use `createMotionHarness` from `tests/support/motion-harness.ts` for command-level
regressions. It drives a portable root, React, input routing and the painter with
a manual clock. For example, in a Vitest TSX test:

```tsx
// import { exactly, nth } from './support/narrow.ts';
const ui = createMotionHarness({ start: 100 });
onTestFinished(ui.destroy);
await ui.render(<View enter={{ translateX: 80, duration: 200 }} style={{ background: '#fff' }} />);
const [middle, end] = exactly(ui.sample([200, 300]), 2);
expect(nth(commands(middle, DrawOp.Rect), 0)[1]).toBeCloseTo(10);
expect(nth(commands(end, DrawOp.Rect), 0)[1]).toBe(0);
```

Await each render or `ui.flush(() => ui.host.activate('toggle'))` before the
next React update, even across roots. Pass asynchronous actions to `flush` so
React can finish their effects before paint. Layout callbacks settle at that
same instant, with a limit of 16 paint passes to catch feedback loops.
Use `at` for absolute milliseconds and `advance` for a relative step. Recorded
coordinates are in device pixels; colors are premultiplied.

This fixture uses explicit left/top and width/height (points or percentages).
Unspecified dimensions fill the parent. Glyphs advance by 0.6 em; no pixels
are rasterized. Missing images fail unless `blankImages: true` is requested.
With that option, `root.createImage` registers a source in the harness's
read-only `pictures` map. Check dimensions, byte counts and resource identity
in submitted frames. Releasing removes that source; destroying clears the map.
Use the Yoga tests for flex layout and measurement, and browser or host tests
for actual font rendering and compositing. These helpers are not package exports.

## Checking pointer routing against a second model

`tests/pointer-model.test.tsx` builds random scenes of nested, rotated, clipped, disabled and modal boxes.
It replays hover, wheel and captured pointers through the runtime, and compares each event with the prediction
of `tests/support/pointer-model.ts`. The model walks the scene itself and imports nothing from `src/`; keep it
that way, because shared code would repeat a fault instead of finding it. A failure names its seed.

If a change to routing is intended, change the model to state the new rule, not to copy the new code. The scenes
use a mouse and no scroll regions. Scrolling, touch and physical devices need their own tests.
