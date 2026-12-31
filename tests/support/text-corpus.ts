import { Font, FontBook, type AtlasJson } from '../../src/gfx/font.ts';
import { hitLine } from '../../src/browser/text-hit.ts';
import { nth } from './narrow.ts';

export const corpus = ['AV', 'office', 'A\0B', 'a\u0301b', 'A😀B', 'A   B', '👩‍🚀', 'a\n\nb', 'long words wrap'];
export function atlasProbe(metrics: AtlasJson) {
  const fonts = new FontBook();
  const font = new Font('ui', 0, metrics, {
    width: metrics.atlas.width,
    height: metrics.atlas.height,
    handle: {},
    bytes: 0,
  });
  fonts.add(font);
  const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
  const style = { font: 'ui', size: 20 };
  return corpus.map((text) => {
    const multiline = text.includes('\n') || text.includes('wrap');
    const shaped = fonts.shape(text, style, multiline ? 60 : Infinity);
    const { selection } = shaped;
    const carets = multiline ? undefined : fonts.measureLine(text, style).offsets;
    if (selection.text !== text || (carets && carets.length !== text.length + 1))
      throw new Error('Lost source offsets');
    for (const cell of selection.cells) {
      const line = nth(selection.lines, cell.line);
      if (
        carets &&
        (Math.abs(nth(carets, cell.start) - cell.x0) > 1e-6 || Math.abs(nth(carets, cell.end) - cell.x1) > 1e-6)
      )
        throw new Error('Caret drift: ' + text);
      if (carets && cell.end - cell.start === 2 && carets[cell.start] !== carets[cell.start + 1])
        throw new Error('Surrogate split');
      for (const scale of [1, 1.25, 2]) {
        const origin = 10.25;
        const at = (cell.x0 * 0.75 + cell.x1 * 0.25) * scale + origin;
        const result = hitLine(selection, line, at, origin, scale, graphemes);
        if (
          result.hit !== cell.start ||
          (result.offset !== text.length && graphemes.segment(text).containing(result.offset)?.index !== result.offset)
        )
          throw new Error('Hit drift: ' + text);
      }
    }
    for (const glyph of shaped.glyphs) {
      const cell = selection.cells.find((c) => c.start === glyph.start && c.end === glyph.end);
      if (!cell || !(glyph.y1 > glyph.y0)) throw new Error('Unmapped glyph');
    }
    return {
      lines: shaped.lines,
      cells: selection.cells.length,
      copy: selection.cells.map((cell) => selection.text.slice(cell.start, cell.end)).join(''),
      height: shaped.height,
    };
  });
}
