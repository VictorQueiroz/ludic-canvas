# Text geometry contract

Use one measured run for painting and selection at the same width. Offsets
index displayed UTF-16 text, not glyph IDs, UTF-8 bytes or source markup.
An interior surrogate offset maps to the start. Hit testing returns the
nearest grapheme boundary; word selection also keeps the cell under the
pointer. Copy slices the displayed string, not the fallback glyph labels.

The offline atlas advances individual code points, with pair kerning where
available. Missing characters draw the fallback question mark, including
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

Run tests/text-corpus.test.ts and tests/browser/typography.spec.ts for the
shared atlas corpus, fallback and restoration. The fixed provider in
native-text tests checks ownership and bridge contracts, not real shaping.
