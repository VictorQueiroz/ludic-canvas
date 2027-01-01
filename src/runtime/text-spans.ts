// Differently styled stretches of one Text. Spans may nest or overlap; this flattens them into
// stretches with one style each. The parts that move glyphs go to the font book, the rest to the painter.
import type { ShapedText, ShapeSpan } from '../gfx/font.ts';
import type { TextSpan, TextSpanStyle } from './types.ts';

interface SpanBox {
  /** The span the background comes from. Neighbors of one owner that look the same are painted together. */
  owner: TextSpan;
  background: string;
  radius: number;
  paddingY: number;
}
/** What the painter reads for the stretch with the same index. */
export interface SpanPaint {
  color?: string | undefined;
  weight?: number | undefined;
  decoration?: 'underline' | 'line-through' | undefined;
  decorationColor?: string | undefined;
  box?: SpanBox | undefined;
}
export interface FlatSpans {
  shape: readonly ShapeSpan[];
  paint: readonly SpanPaint[];
}

const index = (value: number) => Number.isInteger(value) && value >= 0;
const spacing = (value: number | undefined) => value === undefined || (Number.isFinite(value) && value >= 0);

export function flattenSpans(spans: readonly TextSpan[], scale: number, native = false): FlatSpans | undefined {
  const used: TextSpan[] = [];
  const edges = new Set<number>();
  for (const span of spans) {
    const { start, end, style } = span;
    if (!index(start) || !index(end) || end < start)
      throw new Error('A text span needs a start and an end that are UTF-16 indexes in order');
    if (!spacing(style.paddingX) || !spacing(style.paddingY) || !spacing(style.borderRadius))
      throw new Error('Text span padding and borderRadius must be finite and nonnegative');
    if (start === end) continue;
    used.push(span);
    edges.add(start).add(end);
  }
  if (!used.length) return;
  const stops = [...edges].sort((a, b) => a - b);
  const shape: ShapeSpan[] = [];
  const paint: SpanPaint[] = [];
  for (const [i, end] of stops.entries()) {
    const start = stops[i - 1];
    if (start === undefined) continue;
    const over = used.filter((span) => span.start <= start && span.end >= end);
    if (!over.length) continue;
    // A later span wins, property by property.
    const style: TextSpanStyle = {};
    const pads: { end: number; room: number; order: number }[] = [];
    for (const span of over) {
      const values: [string, unknown][] = Object.entries(span.style);
      for (const [key, value] of values) if (value !== undefined) Object.assign(style, { [key]: value });
      const { paddingX: room } = span.style;
      if (span.start === start && room !== undefined) pads.push({ end: span.end, room, order: used.indexOf(span) });
    }
    shape.push({
      start,
      end,
      ...(native && style.weight !== undefined ? { weight: style.weight } : {}),
      ...(pads.length ? { pads } : {}),
      ...(style.fontFamily !== undefined ? { font: style.fontFamily } : {}),
      ...(style.fontSize !== undefined ? { size: style.fontSize * scale } : {}),
      ...(style.letterSpacing !== undefined ? { tracking: style.letterSpacing } : {}),
      ...(style.lineHeight !== undefined ? { lineHeight: style.lineHeight } : {}),
    });
    const owner = over.findLast((span) => span.style.background !== undefined);
    paint.push({
      color: style.color,
      weight: style.weight,
      decoration: style.textDecoration === 'none' ? undefined : style.textDecoration,
      decorationColor: style.textDecorationColor,
      box:
        owner && style.background
          ? { owner, background: style.background, radius: style.borderRadius ?? 0, paddingY: style.paddingY ?? 0 }
          : undefined,
    });
  }
  return { shape, paint };
}

const joined = (a: SpanBox, b: SpanBox) => a.owner === b.owner && a.radius === b.radius && a.paddingY === b.paddingY;

/** Whether two sets of stretches place every glyph identically. */
export const sameShape = (a: FlatSpans | undefined, b: FlatSpans | undefined) =>
  a === b || JSON.stringify(a?.shape) === JSON.stringify(b?.shape);

export interface SpanMark {
  x: number;
  y: number;
  w: number;
  h: number;
  radius: number;
  /** Unset for a line in the text's own color. */
  color: string | undefined;
  line: boolean;
}

/** The backgrounds, then the lines, of a shaped text in its own coordinates. */
export function spanMarks(shaped: Pick<ShapedText, 'runs'>, paint: readonly SpanPaint[]): SpanMark[] {
  const boxes: SpanMark[] = [];
  const lines: SpanMark[] = [];
  let open: { mark: SpanMark; box: SpanBox; line: number; end: number } | undefined;
  for (const run of shaped.runs ?? []) {
    const style = paint[run.span];
    if (!style) continue;
    const { box } = style;
    if (box) {
      const top = run.baseline + run.ascender - box.paddingY;
      const bottom = run.baseline + run.descender + box.paddingY;
      if (open && joined(open.box, box) && open.line === run.line && Math.abs(open.end - run.x0) < 0.01) {
        const { mark } = open;
        const low = Math.max(mark.y + mark.h, bottom);
        mark.y = Math.min(mark.y, top);
        mark.h = low - mark.y;
        mark.w = run.x1 - mark.x;
        open.end = run.x1;
      } else {
        const mark = {
          x: run.x0,
          y: top,
          w: run.x1 - run.x0,
          h: bottom - top,
          radius: box.radius,
          color: box.background,
          line: false,
        };
        boxes.push(mark);
        open = { mark, box, line: run.line, end: run.x1 };
      }
    }
    if (style.decoration)
      lines.push({
        x: run.x0 + run.lead,
        y: run.baseline + run.size * (style.decoration === 'underline' ? 0.16 : -0.3),
        w: run.x1 - run.tail - run.x0 - run.lead,
        h: run.size / 16,
        radius: 0,
        color: style.decorationColor ?? style.color,
        line: true,
      });
  }
  return [...boxes, ...lines];
}
