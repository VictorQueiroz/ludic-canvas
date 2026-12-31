import type { TextSelectionLayout, TextSelectionLine } from '../gfx/font.ts';

// Resolve both the glyph under a word gesture and the nearest grapheme
// boundary on the line already selected by the geometry search.
export function hitLine(
  layout: TextSelectionLayout,
  line: TextSelectionLine,
  x: number,
  origin: number,
  scale: number,
  graphemes: Intl.Segmenter,
) {
  let offset = line.start;
  let hit: number | undefined;
  for (const cell of layout.cells) {
    if (layout.lines[cell.line] !== line) continue;
    // Word gestures use the glyph under the pointer, not the nearest caret.
    if (x >= origin + cell.x0 * scale && x < origin + cell.x1 * scale) hit = cell.start;
    offset = x < origin + ((cell.x0 + cell.x1) * scale) / 2 ? cell.start : cell.end;
    if (offset === cell.start) break;
  }
  const best = { offset, hit };
  const text = layout.text;
  const cluster = graphemes.segment(text).containing(best.offset);
  if (cluster && best.offset > cluster.index)
    best.offset =
      cluster.index + (best.offset - cluster.index < cluster.segment.length / 2 ? 0 : cluster.segment.length);
  return best;
}
