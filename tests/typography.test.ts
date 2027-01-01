import { readFileSync } from 'node:fs';
import { YogaLayout } from '../src/wasm/layout.ts';
import { HostNode } from '../src/runtime/nodes.ts';
import { measureText } from '../src/runtime/text-metrics.ts';
import { describe, expect, it } from 'vitest';
import { Font, FontBook, validateFontMetrics, type AtlasJson, type FontDiagnostic } from '../src/gfx/font.ts';
import { present } from '../src/present.ts';
import { last, nth } from './support/narrow.ts';

function face(codes = [32, 63, 65, 86, 46], em = 1): AtlasJson {
  return {
    atlas: { width: 16, height: 16, size: 32, distanceRange: 4, type: 'mtsdf', yOrigin: 'top' },
    metrics: { emSize: em, lineHeight: em, ascender: -0.8 * em, descender: 0.2 * em },
    glyphs: codes.map((unicode) => ({
      unicode,
      advance: (unicode === 32 ? 0.25 : 0.6) * em,
      ...(unicode === 32
        ? {}
        : {
            planeBounds: { left: 0, top: -0.8 * em, right: 0.6 * em, bottom: 0.2 * em },
            atlasBounds: { left: 0, top: 0, right: 8, bottom: 8 },
          }),
    })),
  };
}
function register(book: FontBook, name: string, index: number, json: AtlasJson) {
  book.add(new Font(name, index, json, { handle: {} as WebGLTexture, width: 16, height: 16, bytes: 1024 }));
}
function fixture(onDiagnostic?: (diagnostic: FontDiagnostic) => void) {
  const book = new FontBook(onDiagnostic);
  const ui = face();
  ui.kerning = [{ unicode1: 65, unicode2: 86, advance: -0.1 }];
  register(book, 'ui', 0, ui);
  const symbols = face([32, 63, 0x3a9, 0x2026], 2);
  present(
    symbols.glyphs.find((glyph) => glyph.unicode === 0x3a9),
    'glyphs match',
  ).advance = 1.6;
  register(book, 'symbols', 1, symbols);
  return book;
}

describe('kerning and explicit fallback', () => {
  it('keeps fallback ink and UTF-16 cells together as the chain and scale change', () => {
    const book = fixture();
    for (const [font, omega] of [
      [['ui', 'symbols'], 16],
      [['ui'], 12],
    ] as const) {
      for (const scale of [1, 2]) {
        const style = { font, size: 20 * scale };
        const text = 'AVΩ😀';
        const run = book.shape(text, style, 30 * scale);
        expect(run.width).toBe((omega + 12) * scale);
        expect(run.lines).toBe(2);
        expect(run.glyphs.map((g) => [g.font, g.start, g.x0, g.y0])).toEqual([
          ['ui', 0, 0, 0],
          ['ui', 1, 10 * scale, 0],
          [font[1] ?? 'ui', 2, 0, 20 * scale],
          ['ui', 3, omega * scale, 20 * scale],
        ]);
        expect(run.selection.cells.map((c) => [c.start, c.end, c.line, c.x1])).toEqual([
          [0, 1, 0, 12 * scale],
          [1, 2, 0, 22 * scale],
          [2, 3, 1, omega * scale],
          [3, 5, 1, (omega + 12) * scale],
        ]);
        const intrinsic = book.measureLine(text, style);
        expect(intrinsic.width).toBe(run.selection.lines.reduce((n, l) => n + l.width, 0));
        expect(intrinsic.offsets).toEqual([0, 12, 22, 22 + omega, 22 + omega, 34 + omega].map((x) => x * scale));
      }
    }
  });
  it('uses pair adjustments in measurement, painting positions, tracking and rich text', () => {
    const book = fixture();
    const shaped = book.shape('AV', { font: 'ui', size: 20 });
    expect(shaped.width).toBe(22);
    expect(nth(shaped.glyphs, 1).x0).toBeCloseTo(10);
    expect(book.shape('A**V**', { font: 'ui', size: 20, rich: true }).width).toBe(22);
    expect(book.shape('AV', { font: 'ui', size: 20, tracking: 0.1 }).width).toBe(26);
    expect(book.shape('AV', { font: 'ui', size: 20, kerning: false }).width).toBe(24);
  });
  it('resets pair context on a wrapped line and applies alignment after kerning', () => {
    const book = fixture();
    expect(book.shape('AV', { font: 'ui', size: 20 }, 22).lines).toBe(1);
    const narrow = book.shape('AV', { font: 'ui', size: 20 }, 21);
    expect(narrow.lines).toBe(2);
    expect(narrow.width).toBe(12);
    expect(nth(narrow.glyphs, 1).x0).toBe(0);
    expect(nth(book.shape('AV', { font: 'ui', size: 20, align: 'right' }, 40).glyphs, 0).x0).toBeCloseTo(18);
  });
  it('includes spacing-boundary pairs in both greedy wrapping and glyph placement', () => {
    const book = new FontBook();
    const json = face();
    json.kerning = [
      { unicode1: 65, unicode2: 32, advance: -0.05 },
      { unicode1: 32, unicode2: 86, advance: -0.02 },
    ];
    register(book, 'ui', 0, json);
    const shaped = book.shape('A V', { font: 'ui', size: 20 }, 28);
    expect(shaped.lines).toBe(1);
    expect(shaped.width).toBe(28);
    expect(nth(shaped.glyphs, 1).x0).toBeCloseTo(15.6);
    expect(book.shape('A V', { font: 'ui', size: 20 }, 27).lines).toBe(2);
  });
  it('uses ordered fallbacks for glyph metrics and atlas identity without cross-face kerning', () => {
    const book = fixture();
    const shaped = book.shape('AΩV', { font: ['ui', 'symbols'], size: 20 });
    expect(shaped.width).toBe(40);
    expect(shaped.glyphs.map((glyph) => glyph.font)).toEqual(['ui', 'symbols', 'ui']);
    expect(nth(shaped.glyphs, 2).x0).toBeCloseTo(28);
    expect(book.shape('AΩV', { font: ['ui', 'symbols'], size: 20 }, 30).lines).toBe(2);
    expect(nth(book.shape('Ω', { font: ['symbols', 'ui'], size: 20 }).glyphs, 0).font).toBe('symbols');
  });
  it('reserves enough line height for fallback ascenders and descenders on a shared baseline', () => {
    const book = fixture();
    const tall = face([32, 63, 0x3a9]);
    tall.metrics = { emSize: 1, lineHeight: 2, ascender: -1.4, descender: 0.6 };
    book.replace(new Font('symbols', 1, tall, { handle: {} as WebGLTexture, width: 16, height: 16, bytes: 1024 }));
    const shaped = book.shape('AΩ', { font: ['ui', 'symbols'], size: 20 });
    expect(shaped.height).toBe(40);
    expect(nth(shaped.glyphs, 0).y0).toBeCloseTo(nth(shaped.glyphs, 1).y0);
  });
  it('finds an ellipsis in the fallback chain and fits the truncated result', () => {
    const book = fixture();
    const shaped = book.shape('AV AV AV', { font: ['ui', 'symbols'], size: 20, maxLines: 1, ellipsis: true }, 40);
    expect(shaped.lines).toBe(1);
    expect(shaped.width).toBeLessThanOrEqual(40);
    expect(last(shaped.glyphs).font).toBe('symbols');
    expect(book.shape('AV AV', { font: 'ui', size: 20, maxLines: 1, ellipsis: true }, 1).width).toBe(0);
  });
  it('keeps cache keys distinct for font order and clears layouts when fonts are replaced', () => {
    const book = fixture();
    const first = book.shape('A', { font: ['ui', 'symbols'], size: 20 });
    expect(book.shape('A', { font: ['symbols', 'ui'], size: 20 })).not.toBe(first);
    const wide = face();
    present(
      wide.glyphs.find((glyph) => glyph.unicode === 65),
      'glyphs match',
    ).advance = 0.9;
    book.replace(new Font('ui', 0, wide, { handle: {} as WebGLTexture, width: 16, height: 16, bytes: 1024 }));
    expect(book.shape('A', { font: ['ui', 'symbols'], size: 20 }).width).toBe(18);
  });
  it('rejects empty chains and misspelled fallbacks even when the primary contains the text', () => {
    const book = fixture();
    expect(() => book.shape('A', { font: [], size: 20 })).toThrow('font');
    expect(() => book.shape('A', { font: ['ui', 'typo'], size: 20 })).toThrow('Unknown font: typo');
  });
  it('reports missing codepoints once per root and ordered chain, with an actionable replacement', () => {
    const diagnostics: FontDiagnostic[] = [];
    const book = fixture((diagnostic) => diagnostics.push(diagnostic));
    book.shape('ΩΩ', { font: ['ui', 'symbols'], size: 20 });
    expect(diagnostics).toHaveLength(0);
    const missing = book.shape('🛸🛸', { font: ['ui', 'symbols'], size: 20 });
    book.shape('🛸', { font: ['ui', 'symbols'], size: 30 }, 100);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      type: 'missing-glyph',
      codePoint: 0x1f6f8,
      character: '🛸',
      fonts: ['ui', 'symbols'],
      replacement: '?',
    });
    expect(nth(diagnostics, 0).message).toContain('U+1F6F8');
    expect(nth(diagnostics, 0).message).toContain('charset');
    expect(missing.glyphs.map((glyph) => glyph.font)).toEqual(['ui', 'ui']);
    book.shape('🛸', { font: ['symbols', 'ui'], size: 20 });
    expect(diagnostics).toHaveLength(2);
    const other: FontDiagnostic[] = [];
    fixture((diagnostic) => other.push(diagnostic)).shape('🛸', { font: ['ui', 'symbols'], size: 20 });
    expect(other).toHaveLength(1);
  });
  it('bounds diagnostic deduplication memory and callback volume for arbitrary text', () => {
    const diagnostics: FontDiagnostic[] = [];
    const book = fixture((diagnostic) => diagnostics.push(diagnostic));
    const text = Array.from({ length: 1200 }, (_, i) => String.fromCodePoint(0x4000 + i)).join('');
    book.shape(text, { font: 'ui', size: 10 });
    book.shape(text, { font: 'ui', size: 20 });
    expect(diagnostics).toHaveLength(1024);
  });
  it('validates pair records and normalizes kerning in the same em units as advances', () => {
    const json = face(undefined, 2);
    json.kerning = [{ unicode1: 65, unicode2: 86, advance: -0.2 }];
    const book = new FontBook();
    register(book, 'scaled', 0, json);
    expect(book.shape('AV', { font: 'scaled', size: 20 }).width).toBe(22);
    for (const kerning of [
      null,
      [{ unicode1: 65, unicode2: 86, advance: NaN }],
      [{ unicode1: 65, unicode2: 10000, advance: 0 }],
      [...json.kerning, ...json.kerning],
    ]) {
      expect(() => validateFontMetrics({ ...json, kerning })).toThrow('kerning');
    }
  });
});

describe('opt-in atlas wrapping', () => {
  function atlas(onDiagnostic?: (diagnostic: FontDiagnostic) => void) {
    const book = fixture(onDiagnostic);
    register(book, 'extra', 2, face([32, 63, 45, 0x2010, 0xf0b, 0x3000, 0x301, 0x1f600, 0x1f601]));
    return book;
  }
  const style = { font: ['ui', 'symbols', 'extra'], size: 10, wrap: 'normal' as const };
  function rows(shaped: ReturnType<FontBook['shape']>) {
    const { lines, text } = shaped.selection;
    return lines.map((l) => text.slice(l.start, l.end));
  }
  it('keeps legacy wrapping distinct from ordinary, anywhere and unwrapped layouts in both caches', () => {
    const book = atlas();
    const input = { ...style, wrap: undefined as 'normal' | 'anywhere' | 'none' | undefined };
    const shape = () => book.shape('A-AAA', input, 18);
    const legacy = shape();
    expect(rows(legacy)).toEqual(['A-A', 'AA']);
    input.wrap = 'normal';
    expect(rows(shape())).toEqual(['A-', 'AAA']);
    input.wrap = 'anywhere';
    expect(rows(shape())).toEqual(['A-A', 'AA']);
    input.wrap = 'none';
    expect(rows(shape())).toEqual(['A-AAA']);
    input.wrap = undefined;
    expect(shape()).toBe(legacy);
    expect(() => {
      Reflect.apply(book.shape, book, ['A', { ...style, wrap: 'invalid' }]);
    }).toThrow(/wrap/i);
  });
  it('uses source characters, not replacement glyphs, for East Asian punctuation and break opportunities', () => {
    const reports: number[] = [];
    const book = atlas((d) => reports.push(d.codePoint));
    const split = (text: string) => rows(book.shape(text, style, 12));
    expect(split('甲乙、丙')).toEqual(['甲', '乙、', '丙']);
    expect(split('甲「乙丙')).toEqual(['甲', '「乙', '丙']);
    expect(split('甲乙っ丙')).toEqual(['甲', '乙っ', '丙']);
    for (const mark of '｡｣､･ｧｨｩｪｫｬｭｮｯｰ') {
      expect(split(`甲乙${mark}丙`)).toEqual(['甲', `乙${mark}`, '丙']);
    }
    expect(split('甲｢乙丙')).toEqual(['甲', '｢乙', '丙']);
    expect(split('甲ｶﾞ丙')).toEqual(['甲', 'ｶﾞ', '丙']);
    expect(rows(book.shape('甲ﾊﾟ丙', { ...style, wrap: 'anywhere' }, 12))).toEqual(['甲', 'ﾊﾟ', '丙']);
    expect(split('甲AA')).toEqual(['甲', 'AA']);
    expect(split('AA\u3000A\tA')).toEqual(['AA', 'A', 'A']);
    expect(rows(book.shape('A‐AAA', style, 18))).toEqual(['A‐', 'AAA']);
    expect(rows(book.shape('A་AAA', style, 18))).toEqual(['A་', 'AAA']);
    expect(rows(book.shape('  A', style, 6))).toEqual(['A']);
    expect(reports.filter((c) => c === 0x7532)).toHaveLength(1);
    expect(reports).not.toContain(9);
  });
  it('reserves discretionary hyphen width only at a taken break and keeps plain UTF-16 offsets', () => {
    const reports: number[] = [];
    const book = atlas((d) => reports.push(d.codePoint));
    const tagged = { ...style, rich: true };
    const full = book.shape('**😀A\u00ad**AA', tagged, 24);
    expect(full.width).toBe(24);
    expect(full.glyphs.map((g) => g.start)).toEqual([0, 2, 4, 5]);
    const taken = book.shape('**😀A\u00ad**AA', tagged, 18);
    expect(rows(taken)).toEqual(['😀A\u00ad', 'AA']);
    expect(taken.selection.text).toBe('😀A\u00adAA');
    expect(taken.glyphs[2]).toMatchObject({ start: 3, end: 4, emphasis: true, font: 'extra' });
    expect(taken.glyphs[3]).toMatchObject({ start: 4, end: 5, emphasis: false, x0: 0 });
    expect(taken.width).toBe(18);
    expect(book.shape('AA\u00adAA', tagged, 12).width).toBe(12);
    expect(rows(book.shape('AA\u200bAA', tagged, 18))).toEqual(['AA', 'AA']);
    expect(book.shape('A\u200bV', style, 11).width).toBe(11);
    expect(book.measureLine('A\u200b\u00adV', style).offsets).toEqual([0, 6, 6, 6, 11]);
    expect(reports).toEqual([]);
  });
  it('trims only blank whitespace, not marks or joined glyphs based on spaces', () => {
    const book = atlas();
    for (const gap of [' ', '\t', '\u3000']) {
      const marked = gap + '\u0301';
      for (const wrap of ['normal', 'anywhere', 'none'] as const) {
        const policy = { ...style, wrap };
        const unbounded = book.shape('A' + marked + '  ', policy);
        expect(rows(unbounded)).toEqual(['A' + marked]);
        expect(unbounded.glyphs.at(-1)).toMatchObject({ start: 2, end: 3, font: 'extra' });
        expect(unbounded.width).toBe(Math.ceil(book.measureLine('A' + marked, policy).width));
        if (wrap === 'none') continue;
        expect(rows(book.shape('A' + marked + 'A', policy, 18))).toEqual(['A' + marked, 'A']);
        expect(rows(book.shape('A' + marked, policy, 12))).toEqual(['A', marked]);
      }
    }
    expect(rows(book.shape('A \u200d😀', style, 12))).toEqual(['A', ' \u200d😀']);
  });
  it('keeps hidden selectors after a discretionary break out of the preceding cell', () => {
    const shaped = atlas().shape('A\u00ad\ufe0fAA', style, 12);
    expect(rows(shaped)).toEqual(['A\u00ad', 'AA']);
    expect(shaped.selection.cells.map((c) => [c.start, c.end])).toEqual([
      [0, 1],
      [1, 2],
      [3, 4],
      [4, 5],
    ]);
  });
  it('groups common combining and emoji sequences even when wider than the line', () => {
    const book = atlas();
    for (const group of ['A\u0301', '😀\u200d😁', '🇧🇷', '👍🏽', '1\ufe0f\u20e3']) {
      for (const wrap of ['anywhere', 'normal'] as const) {
        expect(rows(book.shape(group + 'AA', { ...style, wrap }, 6))).toEqual([group, 'A', 'A']);
      }
    }
    expect(rows(book.shape('A AA', { ...style, wrap: 'anywhere' }, 15))).toEqual(['A A', 'A']);
  });
  it('preserves explicit newlines, fits truncation markers and never splits a cluster for ellipsis', () => {
    const book = atlas();
    const noWrap = { ...style, wrap: 'none' as const };
    expect(rows(book.shape('AAAA\r\n\nAA\r', noWrap, 6))).toEqual(['AAAA', '', 'AA', '']);
    const one = { ...noWrap, maxLines: 1, ellipsis: true };
    expect(book.shape('A\u0301', { ...one, wrap: 'anywhere' }, 6).selection.text).toBe('…');
    expect(book.shape('AAAA', one, 18).selection.text).toBe('AA…');
    expect(book.shape('A\u0301AA', one, 12).selection.text).toBe('…');
    expect(book.shape('AAAA', one, 3).selection.text).toBe('');
    expect(book.shape('AAAA', { ...one, ellipsis: false }, 12).selection.text).toBe('AA');
    expect(book.shape('AA\u00adAA', { ...one, wrap: 'normal' }, 18).selection.text).toBe('AA…');
    expect(book.shape('A\nA', one, 18).selection.text).toBe('A…');
  });
  it('invalidates Yoga, caret metrics and resolved style when the atlas policy changes', async () => {
    const layout = await YogaLayout.load(readFileSync(new URL('../assets/layout.wasm', import.meta.url)));
    const ctx = { layout, fonts: atlas(), textScale: 1, invalidate() {} };
    const parent = new HostNode('view', {}, ctx);
    const props = (textWrap: 'none' | 'normal') => ({
      children: 'AA\u200bAA',
      style: { width: 18, fontFamily: style.font, fontSize: 10, textWrap },
    });
    const text = new HostNode('text', props('none'), ctx);
    parent.append(text);
    const box = new Float32Array(4);
    const height = () => {
      layout.calculate(parent.yoga, 100, 100);
      layout.readLayouts(new Uint32Array([text.yoga]), box);
      return box[3];
    };
    try {
      expect(height()).toBe(10);
      expect(text.shape(18).height).toBe(10);
      text.update(props('normal'));
      expect(height()).toBe(20);
      expect(rows(text.shape(18))).toEqual(['AA', 'AA']);
      expect(measureText(ctx, 'A\u200bV', props('normal').style).offsets).toEqual([0, 6, 6, 11]);
    } finally {
      parent.destroy();
      layout.dispose();
    }
  });
});
