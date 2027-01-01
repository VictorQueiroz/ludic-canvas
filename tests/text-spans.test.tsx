import { describe, expect, it } from 'vitest';
import { Font, FontBook, type AtlasJson, type ShapedText, type TextStyle } from '../src/gfx/font.ts';
import { flattenSpans, spanMarks } from '../src/runtime/text-spans.ts';
import { DrawOp, RecordingRenderer, Text, View, type TextSpan } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { FixedText } from './support/fixed-text.ts';
import { nth } from './support/narrow.ts';

/** Every character of a face has one advance, so widths can be counted. */
function face(advance: number, lineHeight = 1): AtlasJson {
  return {
    atlas: { width: 16, height: 16, size: 32, distanceRange: 4 },
    metrics: { emSize: 1, lineHeight, ascender: -0.8 * lineHeight, descender: 0.2 * lineHeight },
    glyphs: Array.from({ length: 96 }, (_, i) => i + 32)
      .concat(0x2013, 0x2014, 0xdf)
      .map((unicode) => ({
        unicode,
        advance,
        ...(unicode === 32
          ? {}
          : {
              planeBounds: { left: 0, top: -0.8, right: advance, bottom: 0.2 },
              atlasBounds: { left: 0, top: 0, right: 8, bottom: 8 },
            }),
      })),
  };
}
function fonts() {
  const book = new FontBook();
  const texture = { handle: {}, width: 16, height: 16, bytes: 1024 };
  book.add(new Font('body', 0, face(0.5), texture));
  book.add(new Font('mono', 1, face(1, 1.5), texture));
  return book;
}
const base: TextStyle = { font: 'body', size: 10, wrap: 'normal' };
const rows = (shaped: ShapedText) =>
  shaped.selection.lines.map(({ start, end }) => shaped.selection.text.slice(start, end));
function shape(text: string, spans: TextSpan[], width = Infinity, style: Partial<TextStyle> = {}) {
  const flat = flattenSpans(spans, 1);
  const shaped = fonts().shape(text, { ...base, ...style, ...(flat ? { spans: flat.shape } : {}) }, width);
  return { shaped, marks: spanMarks(shaped, flat?.paint ?? []) };
}
const code = (start: number, end: number): TextSpan => ({
  start,
  end,
  style: { fontFamily: 'mono', paddingX: 4, paddingY: 1, background: '#222222', borderRadius: 3, lineHeight: 0 },
});

describe('text spans in layout', () => {
  it.each(['normal', undefined] as const)('breaks lines with the width each span really has (wrap %s)', (wrap) => {
    const text = 'aa bbbb cc';
    const plain = wrap ? { wrap } : { wrap: undefined };
    const limit = 50;
    expect(rows(shape(text, [], limit, plain as Partial<TextStyle>).shaped)).toEqual(['aa bbbb cc']);
    // "aa " is 15 and the span is 40 + 8, so it moves to its own line whole.
    const { shaped } = shape(text, [code(3, 7)], limit, plain as Partial<TextStyle>);
    expect(rows(shaped)).toEqual(['aa', 'bbbb', 'cc']);
    expect(shaped.runs).toMatchObject([{ span: 0, line: 1, x0: 0, x1: 48, lead: 4, tail: 4 }]);
  });

  it('pads the ends of a span only, also when it continues on another line', () => {
    const { shaped, marks } = shape('aaaa bbbb', [code(0, 9)], 50);
    expect(rows(shaped)).toEqual(['aaaa', 'bbbb']);
    expect(marks.map(({ x, w }) => [x, w])).toEqual([
      [0, 44],
      [0, 44],
    ]);
    expect(shaped.selection.cells[1]).toMatchObject({ x0: 14, x1: 24 });
  });

  it('keeps a shared baseline and grows a line only for a span that asks for room', () => {
    const top = (shaped: ShapedText, span: number | undefined) =>
      shaped.glyphs.find((glyph) => glyph.span === span)?.y0 ?? NaN;
    const same = shape('ab', [{ start: 1, end: 2, style: { fontFamily: 'mono', lineHeight: 0 } }]).shaped;
    expect(same.height).toBe(10);
    const big = shape('ab', [{ start: 1, end: 2, style: { fontSize: 20 } }]).shaped;
    expect(big.height).toBe(20);
    // Both glyph boxes reach 0.8 em above the baseline.
    expect(top(big, undefined) + 8).toBeCloseTo(top(big, 0) + 16);
    expect(big.width).toBe(15);
  });

  it('lets later spans win per property and joins the background of a nested one', () => {
    const flat = flattenSpans(
      [
        { start: 0, end: 6, style: { color: '#111111', background: '#333333', paddingX: 2 } },
        { start: 2, end: 4, style: { color: '#ffffff', textDecoration: 'underline' } },
      ],
      1,
    );
    expect(flat?.shape.map(({ start, end, pads }) => [start, end, pads])).toEqual([
      [0, 2, [{ end: 6, room: 2, order: 0 }]],
      [2, 4, undefined],
      [4, 6, undefined],
    ]);
    expect(flat?.paint.map(({ color, decoration }) => [color, decoration])).toEqual([
      ['#111111', undefined],
      ['#ffffff', 'underline'],
      ['#111111', undefined],
    ]);
    const shaped = fonts().shape('abcdef', { ...base, spans: flat?.shape ?? [] });
    expect(shaped.runs?.map(({ lead, tail }) => [lead, tail])).toEqual([
      [2, 0],
      [0, 0],
      [0, 2],
    ]);
    expect(spanMarks(shaped, flat?.paint ?? [])).toMatchObject([
      { x: 0, w: 34, line: false },
      { x: 12, w: 10, line: true, color: '#ffffff' },
    ]);
  });

  it('resolves each background property from the spans around it', () => {
    const outer = { start: 0, end: 6, style: { background: '#333333', paddingY: 2, borderRadius: 4 } };
    const marks = (style: TextSpan['style']) => shape('abcdef', [outer, { start: 2, end: 4, style }]).marks;
    expect(marks({ background: '#ff0000' })).toMatchObject([
      { x: 0, w: 10, h: 14, radius: 4, color: '#333333' },
      { x: 10, w: 10, h: 14, radius: 4, color: '#ff0000' },
      { x: 20, w: 10, h: 14, radius: 4, color: '#333333' },
    ]);
    expect(marks({ paddingY: 5 })).toMatchObject([{ h: 14 }, { h: 20, radius: 4, color: '#333333' }, { h: 14 }]);
    expect(marks({ color: '#ffffff' })).toHaveLength(1);
  });

  it('keeps ranges on the source text through capitals and line endings', () => {
    const at = (text: string, start: number, end: number) => {
      const { shaped } = shape(text, [{ start, end, style: { color: '#ffffff' } }], Infinity, { upper: true });
      const marked = shaped.glyphs.filter((glyph) => glyph.span === 0);
      return marked.map((glyph) => shaped.selection.text.slice(glyph.start, glyph.end)).join('');
    };
    expect(at('ß ab', 2, 3)).toBe('A');
    expect(at('ß ab', 0, 1)).toBe('SS');
    expect(at('a\r\nbc', 3, 4)).toBe('B');
    // Capitals add the character that the line ending loses.
    expect(at('ß\r\nb', 0, 1)).toBe('SS');
    expect(at('ß\r\nb', 3, 4)).toBe('B');
  });

  it('keeps surrogate and combining sequences together when wrapping styled text', () => {
    const { shaped } = shape(
      '🙂éab',
      [
        { start: 0, end: 1, style: { color: '#ff0000' } },
        { start: 1, end: 4, style: { color: '#00ff00' } },
        { start: 4, end: 4, style: { fontSize: 80 } },
      ],
      10,
      { wrap: 'normal' },
    );
    expect(shaped.glyphs[0]).toMatchObject({ start: 0, end: 2, span: 0 });
    expect(shaped.selection.lines.some((line) => line.start === 3)).toBe(false);
    expect(shaped.glyphs.slice(1, 3).map((g) => g.span)).toEqual([1, 1]);
  });
  it('truncates styled text with an ellipsis inside the limit', () => {
    const { shaped } = shape('aaaa bbbb', [code(5, 9)], 45, { maxLines: 1, ellipsis: true });
    expect(shaped.width).toBeLessThanOrEqual(45);
    expect(shaped.selection.text).toBe('aaaa...');
  });

  it('rejects ranges and sizes that cannot be laid out', () => {
    for (const [start, end] of [
      [2, 1],
      [-1, 1],
      [0.5, 1],
    ] as const)
      expect(() => flattenSpans([{ start, end, style: {} }], 1)).toThrow(/UTF-16/);
    expect(() => flattenSpans([{ start: 0, end: 1, style: { paddingX: -1 } }], 1)).toThrow(/padding/);
    expect(() => shape('ab', [{ start: 0, end: 1, style: { fontSize: 0 } }])).toThrow(/font size/);
    expect(() => shape('ab', [{ start: 0, end: 1, style: { fontFamily: 'missing' } }])).toThrow(/Unknown font/);
  });
});

describe('normal wrapping of Latin punctuation', () => {
  it('breaks after a hyphen inside a word and around dashes, as browsers do', () => {
    const lines = (text: string, characters: number) => rows(shape(text, [], characters * 5).shaped);
    expect(lines('variable-height rows', 13)).toEqual(['variable-', 'height rows']);
    expect(lines('to version -1', 12)).toEqual(['to version', '-1']);
    expect(lines('pages 10-12', 9)).toEqual(['pages', '10-12']);
    expect(lines('one\u2014two', 4)).toEqual(['one\u2014', 'two']);
    expect(lines('three\u2014two', 5)).toEqual(['three', '\u2014two']);
    expect(lines('9\u201312', 3)).toEqual(['9\u2013', '12']);
  });
});

describe('spans over a fallback face', () => {
  // The first face has no Greek; the second is taller.
  function shaped(spans: TextSpan[]) {
    const book = new FontBook();
    const texture = { handle: {}, width: 16, height: 16, bytes: 1024 };
    const { glyphs, ...plain } = face(0.5);
    book.add(new Font('latin', 0, { ...plain, glyphs, metrics: { ...plain.metrics, lineHeight: 2 } }, texture));
    const metrics = { emSize: 1, lineHeight: 1.4, ascender: -1.2, descender: 0.2 };
    book.add(
      new Font('greek', 1, { ...plain, glyphs: [...glyphs, { unicode: 0x3b1, advance: 0.5 }], metrics }, texture),
    );
    const flat = flattenSpans(spans, 1);
    const style: TextStyle = { font: ['latin', 'greek'], size: 10, ...(flat ? { spans: flat.shape } : {}) };
    const result = book.shape('a\u03b1b', style);
    return { result, marks: spanMarks(result, flat?.paint ?? []) };
  }
  const baseline = (text: ShapedText) => nth(text.glyphs, 0).y0;
  it.each([
    [0, 3],
    [1, 2],
    [0, 1],
  ])('keeps every glyph in place when a color covers [%i, %i)', (start, end) => {
    const plain = shaped([]).result;
    const { result } = shaped([{ start, end, style: { color: '#ff0000' } }]);
    expect(baseline(result)).toBe(baseline(plain));
    expect(result.height).toBe(plain.height);
  });
  it('gives a span the metrics of every face in it, in its background and its line', () => {
    const { marks } = shaped([{ start: 0, end: 3, style: { background: '#222222' } }]);
    // From 1.2 em above the baseline to 0.2 em below it.
    expect(marks).toMatchObject([{ h: 14 }]);
    const { marks: latin } = shaped([{ start: 0, end: 1, style: { background: '#222222' } }]);
    expect(latin).toMatchObject([{ h: 10 }]);
  });
});

it('breaks at a soft hyphen with one the face of the span has', () => {
  const book = new FontBook();
  const texture = { handle: {}, width: 16, height: 16, bytes: 1024 };
  const { glyphs, ...plain } = face(0.5);
  book.add(new Font('body', 0, { ...plain, glyphs: [...glyphs, { unicode: 0x2010, advance: 0.5 }] }, texture));
  // A missing character shows as a question mark, which is too wide for the line.
  const wide = glyphs.map((glyph) => (glyph.unicode === 63 ? { ...glyph, advance: 2 } : glyph));
  book.add(new Font('mono', 1, { ...plain, glyphs: wide }, texture));
  const widths = (spans: TextSpan[]) => {
    const flat = flattenSpans(spans, 1);
    return book
      .shape('ab\u00adcd', { ...base, ...(flat ? { spans: flat.shape } : {}) }, 15)
      .selection.lines.map(({ width }) => width);
  };
  expect(widths([])).toEqual([15, 10]);
  expect(widths([{ start: 0, end: 5, style: { fontFamily: 'mono' } }])).toEqual([15, 10]);
});

describe('span padding beside characters that are not drawn', () => {
  it.each([
    ['emphasis markers', '**a**', { rich: true }],
    ['a trailing wrapping control', 'a\u200b', {}],
    ['a leading wrapping control', '\u200ba', {}],
    ['a trailing line break', 'a\n', {}],
  ] as const)('stays with the text next to %s', (_name, text, style) => {
    const span = (paddingX: number) => shape(text, [{ start: 0, end: text.length, style: { paddingX } }], 100, style);
    expect(span(4).shaped.width).toBe(span(0).shaped.width + 8);
    expect(span(4).shaped.runs?.[0]).toMatchObject({ lead: 4, tail: 4 });
  });
  it('is kept when a nested span covers the hidden characters', () => {
    const outer = { start: 0, end: 5, style: { paddingX: 4 } };
    const marker = { start: 0, end: 2, style: { color: '#ff0000' } };
    const { shaped } = shape('**a**', [outer, marker], 100, { rich: true });
    expect(shaped.runs).toMatchObject([{ lead: 4, tail: 4 }]);
  });
  it('comes from the last span that sets it at an edge', () => {
    const pad = (start: number, end: number, paddingX: number) => ({ start, end, style: { paddingX } });
    const extra = (...spans: TextSpan[]) =>
      shape('abcd', spans, 100).shaped.width - shape('abcd', [], 100).shaped.width;
    expect(extra(pad(0, 2, 4), pad(0, 2, 2))).toBe(4);
    expect(extra(pad(0, 2, 4), pad(0, 2, 0))).toBe(0);
    expect(extra(pad(0, 4, 4), pad(1, 2, 3))).toBe(14);
    expect(extra(pad(1, 2, 3), pad(0, 4, 4))).toBe(8);
    // The earlier span keeps its far edge.
    expect(extra(pad(0, 3, 4), pad(0, 2, 1))).toBe(6);
  });
  it('takes no room when the span draws nothing', () => {
    const { shaped } = shape('ab\u200b', [{ start: 2, end: 3, style: { paddingX: 4 } }], 100);
    expect(shaped.width).toBe(shape('ab', [], 100).shaped.width);
  });
});

describe('painting text spans', () => {
  const paragraph = (spans: TextSpan[], color = '#ffffff') => (
    <View style={{ width: 200, height: 40 }}>
      <Text spans={spans} style={{ fontSize: 10, color }}>
        abcd
      </Text>
    </View>
  );
  it('draws a background, a line and glyphs in the span color, and restyles without a new layout', async ({
    onTestFinished,
  }) => {
    const ui = createMotionHarness();
    onTestFinished(ui.destroy);
    const spans = (color: string): TextSpan[] => [
      { start: 1, end: 3, style: { color, background: '#0000ff', textDecoration: 'underline' } },
    ];
    const frame = await ui.render(paragraph(spans('#ff0000')));
    const rects = commands(frame, DrawOp.Rect);
    expect(rects.map((rect) => [rect[1], rect[3]])).toEqual([
      [6, 12],
      [6, 12],
    ]);
    const colors = (from: typeof frame) => commands(from, DrawOp.Glyph).map((glyph) => Array.from(glyph.slice(5, 9)));
    const first = colors(frame);
    expect(first).toHaveLength(4);
    expect(first[1]).toEqual(first[2]);
    expect(first[0]).not.toEqual(first[1]);
    const next = await ui.render(paragraph(spans('#00ff00')));
    expect(colors(next)[0]).toEqual(first[0]);
    expect(colors(next)[1]).not.toEqual(first[1]);
    expect(nth(commands(next, DrawOp.Rect), 1).slice(5, 8)).not.toEqual(nth(rects, 1).slice(5, 8));
    expect(commands(await ui.render(paragraph([])), DrawOp.Rect)).toHaveLength(0);
  });

  it('paints wrapped native fragments from one paragraph and releases the handle', async ({ onTestFinished }) => {
    class Paragraphs extends FixedText {
      shapeSpans(text: string, style: TextStyle, width: number) {
        expect(text).toBe('abcd');
        expect(style.spans).toEqual([
          { start: 0, end: 3, font: 'mono', size: 12, tracking: 0.1 },
          { start: 3, end: 4 },
        ]);
        const runs = [0, 0, 1].map((span, i) => ({
          span,
          line: i === 0 ? 0 : 1,
          x0: i === 2 ? 6 : 0,
          x1: i === 1 ? 6 : 12,
          baseline: i === 0 ? 10 : 22,
          lead: 0,
          tail: 0,
          size: 12,
          ascender: -10,
          descender: 2,
        }));
        return { ...this.shape(text, style, width), runs, height: 24 };
      }
    }
    const nativeText = new Paragraphs();
    const ui = createMotionHarness({ nativeText, renderer: new RecordingRenderer({ version: 2, textSpans: true }) });
    onTestFinished(ui.destroy);
    const render = (color: string) =>
      ui.render(
        paragraph([
          { start: 0, end: 0, style: { fontSize: 99 } },
          {
            start: 0,
            end: 3,
            style: {
              fontFamily: 'mono',
              fontSize: 12,
              letterSpacing: 0.1,
              color,
              background: '#0000ff',
              textDecoration: 'underline',
            },
          },
          { start: 3, end: 4, style: { color: '#00ff00' } },
        ]),
      );
    const frame = await render('#ff0000');
    const rows = commands(frame, DrawOp.TextRun);
    expect(rows.map((row) => [row[13], row[14], row[5], row[6]])).toEqual([
      [2, 1, 1, 0],
      [2, 2, 1, 0],
      [2, 3, 0, 1],
    ]);
    const id = nth(rows, 0)[1];
    expect(rows.every((row) => row[1] === id)).toBe(true);
    expect(commands(frame, DrawOp.Rect).map((row) => [row[3], row[5], row[7]])).toEqual([
      [12, 0, 1],
      [6, 0, 1],
      [12, 1, 0],
      [6, 1, 0],
    ]);
    const updated = nth(commands(await render('#00ff00'), DrawOp.TextRun), 0);
    expect([updated[1], updated[5], updated[6]]).toEqual([id, 0, 1]);
    await ui.render(null);
    expect(nativeText.runs.size).toBe(0);
  });

  it('reports hosts whose own text shaping cannot style a span', async ({ onTestFinished }) => {
    const ui = createMotionHarness({ nativeText: new FixedText() });
    onTestFinished(ui.destroy);
    await expect(ui.render(paragraph([{ start: 0, end: 1, style: { color: '#ff0000' } }]))).rejects.toThrow(/atlas/);
  });
});
