# Text geometry contract

Use one measured run for painting and selection at the same width. Offsets
index displayed UTF-16 text, not glyph IDs, UTF-8 bytes or source markup.
An interior surrogate offset maps to the start. Hit testing returns the
nearest grapheme boundary; word selection also keeps the cell under the
pointer. Copy slices the displayed string, not the fallback glyph labels.

The atlas tries the named faces in order for each code point in one
paragraph. Kerning stays within a face. After all faces miss, it reports
a missing glyph and draws the fallback question mark, including
unsupported emoji. It does not implement ligatures, bidi, contextual Arabic
or Indic shaping. A combining sequence can have several cells but must not
acquire an interior caret from a pointer. Explicit line breaks can create
empty lines; wrapping may omit boundary spaces from selection cells. Editing
advances still include spaces. Faces share a baseline centered using the
largest ascent, descent and natural line height in each line. Advance boxes
are not ink bounds.

A shaping provider may return fewer glyphs, different fallback metrics and
different wrap points. Compare its carets and ranges to its own painted
paragraph, not atlas widths. Never apply atlas kerning to positioned glyphs.
An embedded NUL must not truncate the remainder of a run. Keep pointer
coordinates and selection rectangles on the same scale as the painted run.

The optional `createShaper` binds one face to its font bytes. A family
name does not switch it. Use another provider to change faces. It rejects
multi-face lists; it cannot retry a missing cluster in another face.
Check `glyphs(id)` for glyph ID zero (.notdef), including missing emoji.
Only Latin, Common and Inherited script characters pass the script check.
Arabic, Hebrew, Devanagari, Thai, Han and other scripts, and bidi controls,
are refused. Passing this check does not guarantee coverage.

It wraps already positioned clusters without reshaping line edges.
Query ranges one line at a time; a soft-wrap caret starts the next line.
The portable `nativeSelection` prop still requests unwrapped text.
See the [matched layout probe](../tools/shaping/README.md).

Run tests/text-corpus.test.ts and tests/browser/typography.spec.ts for the
shared atlas corpus, fallback and restoration. The fixed provider in
native-text tests checks ownership and bridge contracts, not real shaping.
