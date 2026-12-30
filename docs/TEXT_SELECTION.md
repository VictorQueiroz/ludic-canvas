# Browser text selection

Run
`npm run dev` and open `/selection/` for two independent
interactive roots and a paste target.

## Chromium research

Eleven questions were submitted directly to DeepWiki's public MCP endpoint for
`chromium/chromium`. Its index was insufficient for the requested core paths:
the answers repeatedly reported that the selection implementations were absent.
Those gaps are evidence limits, not verified Chromium behavior. The follow-up
therefore inspected the actual upstream source files. No Chromium code was
copied into this implementation.

The question/answer records are available through DeepWiki:

1. [Blink mouse selection](https://deepwiki.com/search/explain-blink-noneditable-text_3915411f-64fa-4073-b25c-2c9a10c14df3)
2. [Caret mapping and Unicode](https://deepwiki.com/search/how-does-chromium-map-pointer_ef100d89-95d2-4fcc-8a29-63c059e261f5)
3. [Cross-node boundaries](https://deepwiki.com/search/how-does-chromium-select-acros_27fcdec0-9065-43df-8ef9-4388974ea907)
4. [Keyboard and clipboard](https://deepwiki.com/search/how-do-chromium-noneditable-se_24931f29-7205-4263-9602-c1464ae15dff)
5. [Autoscroll and touch](https://deepwiki.com/search/explain-chromium-drag-selectio_df712f44-c733-4ad1-8b4e-22675cb21936)
6. [Highlight painting](https://deepwiki.com/search/explain-chromium-painting-sele_d61c93fa-9051-49f9-9ee0-12bb70c24e9f)
7. [Blink controller follow-up](https://deepwiki.com/search/in-thirdpartyblinkrenderercore_45911ca4-e416-4b5a-9a41-860a348a0e41)
8. [Selection modifier follow-up](https://deepwiki.com/search/in-thirdpartyblinkrenderercore_b6317635-3d6d-437f-8999-854602ab801d)
9. [Clipboard follow-up](https://deepwiki.com/search/in-thirdpartyblinkrenderercore_b0623ce7-dd94-4cb6-aaaa-42f754029e0c)
10. [Views UI labels](https://deepwiki.com/search/in-uiviewscontrolslabelcc-and_94ba33e5-f570-4a37-a0d7-909ca3efb014)
11. [Views versus Blink](https://deepwiki.com/search/in-uigfxrendertextcc-uigfxsele_21540403-8522-4a13-adcd-2d78fa428a25)

The primary-source findings used here:

- [Blink SelectionController](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/editing/selection_controller.cc):
  `HandleMousePressEvent` dispatches by click count; double click expands to a
  word and triple click to a paragraph. Dragging updates a directional selection
  from hit-test positions. Editable, selectable and activation boundaries affect
  whether selection starts. This is web content, distinct from native UI.
- [Views SelectionController](https://github.com/chromium/chromium/blob/main/ui/views/selection_controller.cc):
  a single primary press moves or extends the cursor, double click selects a
  word, and triple click selects the label. Word dragging preserves its initial
  word on direction reversal. A timer continues selection beyond the edge;
  release and capture loss stop it. Right-click policy is platform dependent.
- [Views Label](https://github.com/chromium/chromium/blob/main/ui/views/controls/label.cc):
  selection is an explicit label capability. Keyboard and context-menu commands
  support copy and select-all. Obscured labels cannot be selectable. Read-only
  labels do not implement a full editor's arrow-key or undo behavior.
- [Blink ClipboardCommands](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/editing/commands/clipboard_commands.cc):
  copying dispatches the DOM copy event before the default operation. Its default
  path serializes HTML and plain text separately from painting.

These links follow upstream `main`, acquired on the date above. Local raw answers
and source acquisitions are retained under `.local/text-selection/`; they are
not packaged or part of the public source change.

## Local contract

Font layout retains UTF-16 display offsets, advance cells (including spaces) and
line boxes alongside glyph quads. Soft wrapping does not insert newlines into
copied text. Selection uses advances rather than glyph ink; painting shares the
alignment, scaling, line metrics and clipping of the text.

Each browser root owns its selection manager. Anchor and extent stay directional,
with word/paragraph seeds retained while dragging. Runs follow React tree order
across Text elements. Frontmost surfaces and clipping constrain gesture starts.
Scroll-edge dragging uses the existing scroll writer. Native scroll tiles include
selection in their cache key. Touch handles attach to their respective scrolling
content so they travel with the selected glyphs between application frames.
The copy menu stays in root coordinates.

`userSelect` accepts `auto`, `text`, `none` and `all`, inherited through CommonProps.
Plain text defaults to selectable; controls/editors are excluded unless a text
label explicitly opts in. Disabled and pointer-disabled subtrees remain excluded.
`all` selects eligible descendants of its policy owner atomically. Modal changes,
replacement text, unmount, suspension and destruction cancel stale selection and
pending gestures. Layout-only updates preserve offsets.

The adapter mirrors only the current selected string into a hidden root-owned
DOM node. Standard browser copy commands use this selection; the root's copy
handler writes plain text. Right click supplies Copy/Select all. Touch long press
supplies endpoint handles and copy controls. Destruction releases timers,
listeners, handles, menu, mirror and selected node references. Native fields keep
their existing selection and IME.

## Scope and evidence limits

This is Chromium-informed behavior for the current atlas renderer, not full
Blink/Views parity. It does not add complex shaping, bidi, vertical writing,
grapheme-aware line wrapping, text drag-and-drop, HTML clipboard data, native-host
selection or OS touch menus. Pointer offsets snap to Unicode graphemes with
browser Intl.Segmenter, but glyph layout keeps its documented limits. Multi-click
thresholds use 500 ms / 5 CSS pixels rather than an OS preference. Copy uses
displayed uppercase text, strips rich delimiters and omits maxLines-hidden
content. Distinct Text elements copy with newline separators. Virtualized content
is selectable only while mounted.

Physical touch devices, screen readers, native macOS and other browsers are not
qualified by a Windows Chrome software-rendering check. No hardware performance
claim is made. Existing performance acquisitions were not changed.

## Verification

Run `npm run check` and `npx playwright test selection.spec.ts`. The browser
fixture exercises selection across roots, clipboard ownership, native scrolling,
gesture cancellation, clipping and overlapping content. Shift-click extends the
original word or paragraph unit. A tap inside the selected text toggles the touch menu.
A tap elsewhere clears touch selection; a pan does not. Moving a handle or
scrolling hides the menu until both handles are visible and have stayed in
place for 300 ms. A touch can drift up to 10 CSS pixels before cancelling a
pending long press. Trusted touch gestures use Chromium CDP, not synthetic pointers.
Check the per-engine results for skipped tests and use physical devices for
platform-specific gesture qualification.

## Comparing mouse selection with document text

`tests/browser/selection-parity.spec.ts` runs forward and backward drags,
word drags, Shift-click and whitespace double-click on the same sentence in
the document and in a canvas. Each surface supplies its own word geometry.
A separate pixel check verifies that the highlight covers the space between
words. In Firefox, two gestures deliberately follow the canvas contract
rather than document behavior: Shift-click extends by the original word
unit, and double-clicking the space selects that space.

In Chromium and desktop Safari, double-clicking a single space on its leading side selects
the space; on its trailing side it selects the next word. Tests use the
quarter points because the exact midpoint can round to either caret.

## Root controls

After painting, call `root.selection?.selectAll()` to select the selectable runs
in the current view, including the same modal and control boundaries used by the
keyboard shortcut. This does not mount offscreen virtual rows. Read the current
plain text with `root.selection?.text()`; it is empty when another root owns
the document selection. Use `root.selection?.clear()` to dismiss the range.

Call `await root.selection?.copy()` from a user gesture. Copy is best effort:
the browser must allow clipboard access or the document copy command. If the
clipboard request fails after ownership changes, no fallback copy is attempted.
