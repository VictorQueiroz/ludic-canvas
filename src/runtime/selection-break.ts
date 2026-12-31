import type { TextSelectionLine } from '../gfx/font.ts';

/** Mark the selected gap before the next row, even when a newline has no glyph.
 * At a hard wrap the offset belongs to the next row, not both rows. */
export function selectedBreakWidth(lines: readonly TextSelectionLine[], row: number, start: number, end: number) {
  const line = lines[row];
  const next = lines[row + 1];
  return line && next && start < end && start < next.start && end > line.end ? line.height / 4 : 0;
}
