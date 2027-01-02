import { describe, expect, it } from 'vitest';
import { FieldLayout, isRtl, paragraphAt, wordAt, type FieldShape } from '../src/runtime/field-layout.ts';

// Every character is ten pixels wide.
const shape: FieldShape = { width: 100, wrap: true, align: 'left', rtl: false, measure: (text) => text.length * 10 };
const wrapped = (text: string, more?: Partial<FieldShape>) => {
  const layout = new FieldLayout(text, { ...shape, ...more });
  return layout.lines.map(({ start, end }) => text.slice(start, end));
};

describe('field lines', () => {
  it('break after spaces, keep newlines and hang trailing spaces', () => {
    expect(wrapped('alpha beta gamma')).toEqual(['alpha beta ', 'gamma']);
    expect(wrapped('one\n\ntwo')).toEqual(['one', '', 'two']);
    expect(wrapped('')).toEqual(['']);
    expect(wrapped('one\n')).toEqual(['one', '']);
  });
  it('break inside a word that is wider than the field, but not inside a character', () => {
    expect(wrapped('abcdefghijklmno')).toEqual(['abcdefghij', 'klmno']);
    expect(wrapped('e\u0301e\u0301', { width: 30 })).toEqual(['e\u0301', 'e\u0301']);
    expect(wrapped('ab', { width: 5 })).toEqual(['a', 'b']);
  });
  it('break between characters of scripts without spaces', () => {
    expect(wrapped('日本語テキスト', { width: 30 })).toEqual(['日本語', 'テキス', 'ト']);
    // A halfwidth mark stays with its letter.
    expect(wrapped('ﾊﾟﾊﾞ', { width: 30 })).toEqual(['ﾊﾟ', 'ﾊﾞ']);
  });
  it('stay on one line in a single-line field', () => {
    expect(wrapped('alpha beta gamma', { wrap: false })).toEqual(['alpha beta gamma']);
  });
  it('measure only the paragraph that changed', () => {
    let measured = 0;
    const counted = { ...shape, measure: (text: string) => (measured++, text.length * 10) };
    const text = 'alpha beta gamma\n'.repeat(50);
    const before = new FieldLayout(text, counted);
    measured = 0;
    const edited = text.replace('beta', 'better');
    const after = new FieldLayout(edited, counted, before);
    expect(measured).toBeLessThan(20);
    expect(after.lines).toEqual(new FieldLayout(edited, counted).lines);
  });
  it('measure a long word without spaces in proportion to its length', () => {
    const cost = (length: number) => {
      let characters = 0;
      const counted = { ...shape, measure: (text: string) => ((characters += text.length), text.length * 10) };
      const { lines } = new FieldLayout('x'.repeat(length), counted);
      expect(lines.length).toBe(length / 10);
      expect(lines.every(({ start, end }) => end - start === 10)).toBe(true);
      return characters;
    };
    expect(cost(20_000)).toBeLessThan(20_000 * 12);
    expect(cost(40_000)).toBeLessThan(cost(20_000) * 2.1);
  });
  it('keep a character of many code units whole when it is wider than the field', () => {
    const tall = `e${'\u0301'.repeat(100)}`;
    expect(wrapped(`${tall}${tall}x`, { width: 30 })).toEqual([tall, tall, 'x']);
  });
  it('break where browsers do', () => {
    const rows = (text: string, characters: number) => wrapped(text, { width: characters * 10 });
    expect(rows('a b\u00a0c', 4)).toEqual(['a ', 'b\u00a0c']);
    expect(rows('日\u00a0本語', 3)).toEqual(['日\u00a0本', '語']);
    // A no-break space takes its room at the end of a row too.
    expect(rows('abc\u00a0 d', 4)).toEqual(['abc\u00a0 ', 'd']);
    expect(rows('日本、語です。終', 3)).toEqual(['日本、', '語で', 'す。終']);
    expect(rows('「日」「本」', 4)).toEqual(['「日」', '「本」']);
    expect(rows('한국어 단어', 5)).toEqual(['한국어 단', '어']);
    expect(rows('カーテン', 2)).toEqual(['カー', 'テン']);
    expect(rows('on 2020-10-12 -5', 13)).toEqual(['on 2020-10-12 ', '-5']);
    expect(rows('on 2020-10-12', 11)).toEqual(['on ', '2020-10-12']);
    expect(rows('a.b?c=d', 5)).toEqual(['a.b?', 'c=d']);
    expect(rows('ภาษาไทยง่าย', 8)).toEqual(['ภาษาไทย', 'ง่าย']);
  });
  it('reach the end of a row that goes on in the next one', () => {
    const layout = new FieldLayout('abcdefghijklmnopqrst', shape);
    expect(layout.offset(100, 0)).toBe(10);
    expect(layout.offset(0, 1)).toBe(10);
    // One place in the text shows at either end of the break.
    expect([layout.ends(10, 0), layout.ends(10, 1), layout.ends(9, 0), layout.ends(20, 1)]).toEqual([
      ...[true, false, false, false],
    ]);
    expect([layout.lineOf(10), layout.lineOf(10, true), layout.lineOf(9, true)]).toEqual([1, 0, 0]);
  });
  it('put text after a tab at the next stop', () => {
    const tabbed = { ...shape, width: 300, tab: [80, 5] as const };
    const parts = (text: string, more?: Partial<FieldShape>) => {
      const layout = new FieldLayout(text, { ...tabbed, ...more });
      return layout.lines.map((line) => layout.parts(line));
    };
    expect(parts('a\tb\t\tc')).toEqual([
      [
        ['a', 0],
        ['b', 80],
        ['c', 240],
      ],
    ]);
    // A stop that is too near does not separate anything, and one that the text ends at is behind it.
    expect(parts('abcdefgh\ti', { tab: [80.04, 5] })).toEqual([
      [
        ['abcdefgh', 0],
        ['i', 160.08],
      ],
    ]);
    expect(parts('abcdefgh\ti')[0]?.[1]).toEqual(['i', 160]);
    expect(parts('א\tב', { rtl: true })[0]?.map(([, x]) => x)).toEqual([80, 0]);
    const layout = new FieldLayout('a\tb', tabbed);
    expect([0, 1, 2, 3].map((at) => layout.x(at))).toEqual([0, 10, 80, 90]);
    expect(layout.offset(30, 0)).toBe(1);
    expect(layout.offset(60, 0)).toBe(2);
    // It takes the room that it shows when lines break.
    expect(wrapped('a\tbbb', { ...tabbed, width: 100 })).toEqual(['a\t', 'bbb']);
  });
  it('never lose or repeat a character', () => {
    const text = 'a-b  c\n  well-known words,  and   spaces \n日本 x';
    for (const width of [5, 10, 35, 60, 200]) {
      const { lines } = new FieldLayout(text, { ...shape, width });
      let at = 0;
      for (const { start, end } of lines) {
        if (start !== at) expect(text.slice(at, start)).toBe('\n');
        at = end;
      }
      expect(at).toBe(text.length);
    }
  });
});

describe('field places', () => {
  it('give the caret before and after every character, and find it again', () => {
    const layout = new FieldLayout('alpha beta gamma', shape);
    expect([layout.x(0), layout.x(5), layout.lineOf(11), layout.x(11), layout.x(16)]).toEqual([0, 50, 1, 0, 50]);
    expect(layout.offset(0, 0)).toBe(0);
    expect(layout.offset(14, 0)).toBe(1);
    expect(layout.offset(16, 0)).toBe(2);
    // Past the end of a wrapped line, before the next one.
    // Behind the space that hangs past the edge, and no further.
    expect(layout.offset(104, 0)).toBe(10);
    expect(layout.offset(500, 0)).toBe(11);
    expect(layout.offset(500, 9)).toBe(16);
    expect(layout.offset(20, -3)).toBe(2);
  });
  it('run from the right in right-to-left text', () => {
    const layout = new FieldLayout('שלום', { ...shape, rtl: true, align: 'right' });
    expect([layout.x(0), layout.x(4)]).toEqual([100, 60]);
    expect(layout.offset(96, 0)).toBe(0);
    expect(layout.offset(61, 0)).toBe(4);
  });
  it('align lines without moving text that is too wide', () => {
    const center = new FieldLayout('abcd', { ...shape, align: 'center' });
    expect([center.x(0), center.x(4)]).toEqual([30, 70]);
    const wide = new FieldLayout('abcdefghijkl', { ...shape, align: 'right', wrap: false });
    expect(wide.x(0)).toBe(0);
  });
  it('select across lines and show a selected newline', () => {
    const layout = new FieldLayout('ab\n\ncd', shape);
    expect(layout.range(1, 5)).toEqual([
      [10, 0, 14],
      [0, 1, 4],
      [0, 2, 10],
    ]);
    expect(layout.range(2, 2)).toEqual([]);
  });
});

it('finds words, paragraphs and direction', () => {
  expect(wordAt('one two', 5)).toEqual([4, 7]);
  expect(wordAt('one two', 7)).toEqual([4, 7]);
  expect(wordAt('', 0)).toEqual([0, 0]);
  expect(paragraphAt('ab\ncd\nef', 4)).toEqual([3, 5]);
  expect(paragraphAt('ab', 0)).toEqual([0, 2]);
  expect(paragraphAt('\nab', 0)).toEqual([0, 0]);
  expect([isRtl('123 שלום'), isRtl('abc שלום'), isRtl(''), isRtl('abc', 'rtl')]).toEqual([true, false, false, true]);
});
