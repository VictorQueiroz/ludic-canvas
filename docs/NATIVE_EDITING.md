# Native text editing

TextInput and TextArea are introduced in ludic-canvas 0.7.0. The implementation
was developed from `4143a592d62de8121137db3f18255bc436a8c86a` and merged in
[PR 29](https://github.com/VictorQueiroz/ludic-canvas/pull/29).
[Release PR 30](https://github.com/VictorQueiroz/ludic-canvas/pull/30) versions
the package. Publication and deployed revision are verified separately in
[the session handoff](SESSION_HANDOFF.md).

The records from [2026-10-29](#verification-record--2026-10-29) on describe that version, in which a DOM element lay
over each field and drew its text. The sections before them describe the current design.

## Ownership and rendering

- React owns field composition and application values. The fields compose an
  internal editor-bearing View.
- Yoga owns the field's rectangle. The canvas draws all of the field: background,
  border, text, placeholder, selection and caret.
- Text is drawn with the browser's 2D canvas into one picture per field, which is
  then painted like an image. It is drawn again only when it looks different:
  after an edit, a caret blink, a selection, a resize or a loaded web font.
  `src/runtime/field-layout.ts` wraps lines and places the caret, and typing
  measures only the paragraph that changed.
- Each root owns at most one `<input>` and one `<textarea>`, made when a field is
  first focused. The element lies over the focused field without showing, so that
  the system finds the caret. It supplies the keyboard, input methods, clipboard,
  autocorrection and undo. Destroying the root removes both.
- On a fine pointer the element takes no pointer events: the canvas places the
  caret and selects. On a coarse pointer the element is see-through and takes
  touches, so the platform's selection handles and menus appear over the text.
- Fonts are configured through `textStyle.fontFamily` and application CSS or
  FontFace loading. Atlas registration does not load a browser font, and field
  text does not establish shaping or bidi support for canvas Text.

## Public contract

```tsx
const [name, setName] = useState('');
const editor = useRef<TextInputHandle>(null);

<TextInput
  ref={editor}
  id="player-name"
  label="Player name"
  value={name}
  onValueChange={setName}
  maxLength={40}
  style={{ width: 280, height: 44, background: '#243247' }}
  textStyle={{ fontFamily: 'system-ui', fontSize: 16, color: '#edf2ff' }}
/>;
```

Labels must be nonempty and values must remain strings. The default field width
is 100%; default heights are 44 pixels for TextInput and 120 for TextArea.
Size multiline fields explicitly. Field `style` controls
Yoga layout and WebGL decoration. `textStyle.padding` sets the space around
the text (default 10 pixels); Yoga padding does not place it. Root text scale
applies to font size/tracking; line height is a unitless multiplier.

TextInput supports text/search/password types; `inputMode` supplies a
keyboard hint. `maxLength` follows browser UTF-16 length semantics. Enter requests
`onSubmit` in a single-line field outside composition and modifier shortcuts;
TextArea Enter inserts a newline. Readonly fields remain focusable; disabled fields
do not. `error` has no effect in a browser until accessibility support returns; the
native host reports it.

After the first painted frame, refs expose focus(), blur() and select(). Focus
and select return false if unmounted, disabled, suspended or outside the active
modal. `ui.focus(id)` also finds fields. Focus reveals the field through Yoga
ScrollArea ancestors. Fields participate in this root's Tab order, nested modal
trapping and focus return. Editing keys stay with the field; Tab and non-composing
Escape participate in UI routing. Game capture listeners/polling remain
application-owned and must respect editor focus.

## Controlled values and composition

1. Input events call onValueChange with the live string. The callback's
   React updates flush synchronously before value reconciliation. Update state
   directly; debounce persistence or expensive derived work separately.
2. Prop echoes do not assign element.value or selection. Unaccepted edits revert
   to the controlled value. External replacements preserve the current selection
   offsets clamped to the replacement length; they may reset the undo history.
   Typing in another field of the root also starts a new history, because one
   field must not undo what was typed in another.
3. During composition, report drafts and preserve the browser's live editor value.
   A changed external value differing from that draft is queued until composition
   ends and takes precedence over subsequent drafts. Do not transform drafts.
4. Compositionend reconciles the latest committed props even if no frame occurred
   since their update. Duplicate final input notifications do not duplicate the
   change callback. IME key events do not activate submit or Escape dismissal.

## Geometry and layering limits

The application continues to own the frame loop. A field takes part in clipping,
opacity, transforms, stacking and canvas captures like an image. A wheel scrolls
the field's own text before the region around it. Fields behind a modal take no
focus. Context loss or a zero-size canvas ends editing until painting resumes.

Rich text and boxes that grow with their text are unsupported. Mixed-direction
text is drawn correctly, but the caret inside the run that goes the other way is
placed as if it did not. Spelling underlines show only where the element does, on
touch screens. A supplied accessibilityContainer must be aligned with the canvas.
Real keyboards, input methods and selection handles require device qualification;
emulated viewports do not establish that behavior.

On a coarse primary pointer the element uses a font size of at least 16 CSS
pixels, scaled back to the painted size, so that browsers do not zoom in when the
field gets the focus. This does not disable pinch zoom.

## Verification record — 2026-10-29

Node 24.22.1 on macOS; Playwright 1.64.1. The initial Chromium run passed five of
seven contracts. One failed before library loading: the retained trace shows
browser page creation stalled for over 30 seconds. Another used a visible-box
assertion on the deliberately zero-size semantic dialog group; the assertion
was corrected to attachment plus native-editor focus. A subsequent run passed
all 11 then-current editing/catalogue contracts with unchanged test deadlines.

The first Playwright startup also stopped at the documentation export audit:
the new public module had not yet been added to the API generator. Adding it
resolved that build phase. These were separate failures, not SDK startup fixes.

The initial package check passed types/build, 105 unit tests, generated docs/site,
public-boundary audit and independent packed consumers. The expanded browser run
adds actual Chromium clipboard paste/undo and zero-size suspension, plus existing
input, collection and modal regression contracts across the configured engines.
Final outcomes are recorded below.

Initial failure traces are preserved locally under
`/tmp/ludic-canvas-native-editing-2026-10-29/initial/`; generated artifacts are not
part of the npm package. Synthetic composition events test bridge state handling,
not a real OS IME. Clipboard permissions are acquired only in Chromium tests;
clipboard tests in other engines are explicitly skipped. Real IME, physical
iPhone/Android keyboards, screen readers, autofill/password managers and long
editing-session memory behavior have not been acquired by this implementation.

Two additional SDK regressions were reproduced before fixing them: re-entering a
previously emitted string after an external reset was incorrectly ignored, and
hiding a mounted field recreated its editor. The retained native-input comparison
then isolated undo loss to unnecessary semantic-group movement. Value tracking
now follows external resets, and hidden fields/groups remain mounted without
reordering live controls. The native comparison passed on all five configured
projects after the placement fix. Native undo is preserved for prop echoes;
external value replacement still follows the documented browser limits.

The expanded initial run was interrupted after revealing a missing Firefox 1555
binary and platform-specific Home-key assumptions. Firefox was installed using
the pinned Playwright CLI, and the caret test now establishes a caret position
explicitly before testing real typing. A later catalogue test pressed Save before
its DOM mirror became enabled; it now waits for that rendered state. No test
deadlines, motion settings or server ports were changed to address these cases.
All original failure traces and before/after logs remain under the local report
directory above.

### Final results

- SDK source-tree SHA-256: `56e7f95b5802461ebf586b4e95753eb8f9858438ff6ac0bf1f78aa331c0a02ba`
  (sorted `src/**/*.ts`/`*.tsx` paths and bytes, separated by NUL bytes).
- `npm run check`: passed the package build, typecheck, all 105 unit tests,
  generated documentation/site, public boundary audit and independent packed
  consumers. Packed checks now also require and import TextInput/TextArea and
  build an independent consumer containing both fields.
- The final focused browser command below passed **240** contracts with **10**
  explicit skips, no failures and no retries, in 2.6 minutes on the final SDK
  source. It includes new editing/catalogue behavior and existing runtime, scroll
  and VirtualList regression contracts across all five configured projects.
- The 10 skips are three clipboard tests outside Chromium, six touch-only tests in
  desktop configurations, and the existing mobile-WebKit wheel contract.
- `npm run format:check`, `git diff --check` and `npm pack --dry-run`: passed.
  The inspected local package has 0.6.0 metadata, 101 entries and 828,234 packed
  bytes; these are local build facts, not a new registry publication.
- Production-preview visual inspection passed at 1360 and 320 pixel viewports:
  both native values persisted through resizing, no page errors occurred and
  no horizontal document overflow was observed. Screenshots and logs remain
  in `/tmp/ludic-canvas-native-editing-2026-10-29/`.

```sh
npm run test:browser -- tests/browser/editing.spec.ts tests/browser/controls.spec.ts \
  tests/browser/runtime.spec.ts tests/browser/scroll.spec.ts tests/browser/virtual.spec.ts \
  --workers=1 --max-failures=1
```

The local preview is served at `http://127.0.0.1:6175/components/`; choose Edit
profile. This preview serves a local source build with 0.6.0 metadata,
not the registry artifact or a deployed revision. That initial local acquisition preceded publication; current release identity
is recorded separately in the session handoff.

## Release qualification

[Implementation CI run 40911352644](https://github.com/VictorQueiroz/ludic-canvas/actions/runs/40911352644)
passed all eight jobs on `b8d289258ebeee64a61798f0e3b6b05057c3d67a`: package,
type, formatting and distribution checks on Linux/macOS/Windows; **320 browser
passes with 10 explicit skips** across the complete five-project suite; and **16
independent packed/registry consumer passes**. No flaky test was reported.
[The release workflow on the implementation merge](https://github.com/VictorQueiroz/ludic-canvas/actions/runs/40912419212)
also passed its checks and generated the 0.7.0 version PR. SDK source is unchanged
by versioning; the source-tree checksum above remains applicable.

The additional complete local suite stopped at the existing 320-pixel survey
layout case: compact controls did not appear within its existing assertion. An
isolated attempt then failed earlier, before the survey ready marker. Both
traces are retained under `/tmp/ludic-canvas-native-editing-release-2026-10-29/`.
These outcomes have not been attributed to the editor bridge, and the passing
CI results do not establish a fix in that local environment. No SDK behavior,
test deadline, motion setting or browser port was changed in response.

The native desktop has only the U.S. input layout enabled, so real CJK IME
qualification was not acquired. VoiceOver was launched for a bounded smoke test,
but the UI channel timed out before usable spoken/caption evidence was obtained.
It was restored to its original off state and its process termination checked.
Screen-reader qualification therefore remains pending. No claim of physical
mobile-keyboard, real IME or full assistive-technology support follows from this
release.

## Published artifact

The 0.7.0 artifact is published and its tag/gitHead, downloaded tarball integrity
and independent consumer were verified. The npm-installed native fields also
passed editing, undo, multiline, submit, modal-remount and binary asset-loading
checks. See [the 0.7.0 release verification record](RELEASE_0_7_0.md) for exact
identities, registry-availability attempts and the WebKit diagnostic test that
passed on retry in the publication run.
