import { present } from './present.ts';
import type { NativeTextProvider } from './platform/contracts.ts';
import type { TextStyle } from './gfx/font.ts';

type Glyph = { id: number; cluster: number; x: number; y: number; advance: number };
type Point = { x: number; y: number };
type Paragraph = {
  ends: Map<number, Point>;
  glyphs: Glyph[];
  points: Point[];
  height: number;
  lineHeight: number;
  width: number;
};

// Explicit experiment, not imported by the default entry points. One horizontal
// LTR face; callers keep the default rasterizer for unsupported paragraphs.
export async function createShaper(bytes: ArrayBuffer) {
  const hb = await import('harfbuzzjs');
  const face = new hb.Face(new hb.Blob(bytes));
  const font = new hb.Font(face);
  if (!font.nominalGlyph(65)) throw new Error('Expected a Latin shaping face');
  const buffer = new hb.Buffer();
  const extents = font.hExtents();
  const runs = new Map<number, Paragraph>();
  let issued = 0;
  function get(id: number) {
    const p = runs.get(id);
    if (!p) throw new Error('Released paragraph');
    return p;
  }
  function layout(text: string, style: TextStyle, limit: number) {
    const scale = style.size / face.upem;
    const lineHeight = (extents.ascender - extents.descender + extents.lineGap) * scale * (style.lineHeight ?? 1);
    const ends = new Map<number, Point>();
    const glyphs: Glyph[] = [],
      points: Point[] = [];
    let y = 0,
      width = 0,
      base = 0;
    for (const line of text.split('\n')) {
      buffer.reset();
      buffer.addText(line);
      buffer.guessSegmentProperties();
      hb.shape(font, buffer);
      const shaped = buffer.getGlyphInfosAndPositions();
      let x = 0;
      for (let i = 0; i < shaped.length;) {
        const first = present(shaped[i], 'shaped glyph');
        let end = i,
          advance = 0;
        for (let g = shaped[end]; g?.cluster === first.cluster; g = shaped[++end]) advance += (g.xAdvance ?? 0) * scale;
        const next = shaped[end]?.cluster ?? line.length;
        if (next <= first.cluster || (!i && first.cluster !== 0)) throw new Error('Expected monotone LTR clusters');
        if (x > 0 && x + advance > limit) {
          // The same logical offset ends one line and starts the next.
          ends.set(base + first.cluster, { x, y });
          y += lineHeight;
          x = 0;
        }
        for (let k = first.cluster; k < next; k++) points[base + k] = { x, y };
        for (; i < end; i++) {
          const g = present(shaped[i], 'shaped glyph');
          glyphs.push({
            id: g.codepoint,
            cluster: base + g.cluster,
            x: x + (g.xOffset ?? 0) * scale,
            y: y + (extents.ascender - (g.yOffset ?? 0)) * scale,
            advance: (g.xAdvance ?? 0) * scale,
          });
          x += (g.xAdvance ?? 0) * scale;
        }
        width = Math.max(width, x);
      }
      points[base + line.length] = { x, y };
      y += lineHeight;
      base += line.length + 1;
    }
    return { width, height: y, lineHeight, glyphs, points, ends };
  }
  return {
    shape(text, style, width, weight) {
      // Monotone clusters alone cannot detect mixed scripts or a single RTL glyph.
      if (/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]|\p{Bidi_Control}/u.test(text))
        throw new Error('Unsupported shaping script or direction');
      if (typeof style.font !== 'string' && style.font.length > 1) throw new Error('Unsupported shaping font chain');
      if (
        style.tracking ||
        style.kerning === false ||
        style.rich ||
        style.upper ||
        weight ||
        style.ellipsis ||
        style.maxLines ||
        (style.align && style.align !== 'left')
      )
        throw new Error('Unsupported shaping style');
      if (issued >= 0xffffff) throw new Error('Run IDs exhausted');
      const paragraph = layout(text, style, width);
      const id = ++issued;
      runs.set(id, paragraph);
      return { id, width: paragraph.width, height: paragraph.height };
    },
    carets(id) {
      return get(id).points.map((p) => p.x);
    },
    range(id, start, end) {
      const { points, lineHeight, ends } = get(id);
      const a = points[start],
        b = start === end ? points[end] : (ends.get(end) ?? points[end]);
      if (!a || !b || end < start) throw new Error('Invalid range');
      if (a.y === b.y) return [[a.x, a.y, b.x - a.x, lineHeight]];
      throw new Error('Query one line at a time');
    },
    release(id) {
      runs.delete(id);
    },
    glyphs(id: number): readonly Glyph[] {
      return get(id).glyphs;
    },
  } satisfies NativeTextProvider & { glyphs(id: number): readonly Glyph[] };
}
