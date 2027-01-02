// Where a text field's lines, caret and selection go. It only measures text, so it needs no browser.

export interface FieldLine {
  start: number;
  /** Before the newline, and after any spaces that hang past the edge. */
  end: number;
  /** Left edge and width inside the field's content box. */
  x: number;
  width: number;
}
export interface FieldShape {
  width: number;
  wrap: boolean;
  align: 'left' | 'center' | 'right';
  rtl: boolean;
  measure: (text: string) => number;
  /** How far apart tab stops are, and the least room that a tab takes. */
  tab?: readonly [every: number, least: number];
}

// Where a line may end, close to what browsers do. Pieces of a text that stay on one line:
const space = String.raw`\t\v\f\r \u1680\u2000-\u2006\u2008-\u200b\u205f\u3000`;
const ideograph = String.raw`\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u30fc\uff70`;
const opening = '「『（【〔〈《｛［｢';
const closing = '、。，．：；！？）」』】〕〉》｝］｡｣､・';
const pieces = new RegExp(
  [
    // A character of a script written without spaces, with the marks and punctuation that belong to it.
    String.raw`[${opening}]*[${ideograph}][\p{M}\uff9e\uff9f]*[${closing})\]},.!?:;%]*[${space}]*`,
    // A word, up to a hyphen that is no sign, or a question mark as in addresses.
    String.raw`[${opening}]*-*(?:[^\n\-?${space}${ideograph}${opening}]|-(?=\d)|\?(?![\p{L}\p{N}(]))*[\-?]?[${space}]*`,
  ].join('|'),
  'gu',
);
const hangs = new RegExp(`[${space}]`);
/** No line ends before or after these. */
const glue = /[\u00a0\u2007\u202f\u2060\ufeff]/;
/** Nor after these, without a space. */
const holds = new RegExp(`${glue.source}|[.,:;]`);
const follows = new RegExp(String.raw`^[${space}${closing})\],.!?:;%]`);
/** Scripts whose words only a dictionary tells apart. */
const unspaced = /[\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const words = new Intl.Segmenter(undefined, { granularity: 'word' });

/** Without the spaces that hang past the edge. */
function trimmed(text: string) {
  let end = text.length;
  while (end && hangs.test(text.charAt(end - 1))) end--;
  return text.slice(0, end);
}
function* piecesOf(text: string) {
  let held = '';
  for (const [found] of text.matchAll(pieces))
    for (const piece of unspaced.test(found) ? Array.from(words.segment(found), ({ segment }) => segment) : [found]) {
      const first = piece.charAt(0);
      if (held && !holds.test(held.slice(-1)) && !glue.test(first) && !follows.test(first)) {
        yield held;
        held = '';
      }
      held += piece;
    }
  if (held) yield held;
}

const moved = (line: FieldLine, by: number) => ({ ...line, start: line.start + by, end: line.end + by });

/** The first character with a strong direction decides, as `dir="auto"` does. */
export function isRtl(text: string, dir: 'ltr' | 'rtl' | 'auto' = 'auto') {
  if (dir !== 'auto') return dir === 'rtl';
  const strong = /\p{L}/u.exec(text)?.[0];
  return strong !== undefined && /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u.test(strong);
}

export class FieldLayout {
  readonly text: string;
  readonly lines: FieldLine[] = [];
  readonly #shape: FieldShape;
  /** Lines of each paragraph, counted from its start. */
  readonly #paragraphs = new Map<string, FieldLine[]>();
  /** How many characters to look at first when a word has to break. */
  #reach = 32;
  /** Takes paragraphs that did not change from a `previous` layout of the same shape, so typing measures only one. */
  constructor(text: string, shape: FieldShape, previous?: FieldLayout) {
    this.text = text;
    this.#shape = shape;
    let start = 0;
    for (const paragraph of shape.wrap ? text.split('\n') : [text]) {
      const end = start + paragraph.length;
      const known = this.#paragraphs.get(paragraph) ?? (previous ? previous.#paragraphs.get(paragraph) : undefined);
      const first = this.lines.length;
      if (known) for (const line of known) this.lines.push(moved(line, start));
      else if (shape.wrap) this.#wrap(start, end);
      else this.#line(start, end);
      this.#paragraphs.set(paragraph, known ?? this.lines.slice(first).map((line) => moved(line, -start)));
      start = end + 1;
    }
  }
  /** The width of text that starts a line. */
  #measure(text: string) {
    const { measure, tab } = this.#shape;
    if (!tab || !text.includes('\t')) return measure(text);
    let width = 0;
    for (const [index, part] of text.split('\t').entries()) {
      if (index) width = this.#stop(width, tab);
      width += part ? measure(part) : 0;
    }
    return width;
  }
  #stop(from: number, [every, least]: readonly [number, number]) {
    const next = (Math.floor(from / every + 1e-6) + 1) * every;
    return next - from < least ? next + every : next;
  }
  /** What to draw of a line, and where. Tabs are only room between the parts. */
  parts(line: FieldLine): [text: string, x: number][] {
    const text = this.text.slice(line.start, line.end);
    if (!this.#shape.tab || !text.includes('\t')) return [[text, line.x]];
    const { measure, rtl } = this.#shape;
    let at = 0;
    return text.split('\t').flatMap((part): [string, number][] => {
      const before = this.#measure(text.slice(0, at));
      at += part.length + 1;
      return part ? [[part, line.x + (rtl ? line.width - before - measure(part) : before)]] : [];
    });
  }
  #line(start: number, end: number) {
    const { width, wrap, align, rtl } = this.#shape;
    const own = this.#measure(this.text.slice(start, end));
    const seen = wrap ? this.#measure(trimmed(this.text.slice(start, end))) : own;
    // Text wider than a single-line field starts at its own beginning, and scrolls.
    const free = Math.max(0, width - seen);
    const at = align === 'center' ? free / 2 : align === 'right' ? free : 0;
    this.lines.push({ start, end, x: rtl && own > width ? width - own : at, width: own });
  }
  #wrap(from: number, to: number) {
    const { width } = this.#shape;
    let start = from;
    let end = from;
    for (const piece of piecesOf(this.text.slice(from, to))) {
      if (end > start && this.#measure(trimmed(this.text.slice(start, end + piece.length))) > width) {
        this.#line(start, end);
        start = end;
      }
      end += piece.length;
      // A word wider than the field breaks where it must.
      for (let cut = this.#fit(start, end); cut < end; cut = this.#fit(start, end)) {
        this.#line(start, cut);
        start = cut;
      }
    }
    this.#line(start, end);
  }
  /**
   * The last place up to `end` where a line from `start` can break inside a word, and at least one character on.
   * It looks only a little further than the line before was long, so that a long word costs no more than its length.
   */
  #fit(start: number, end: number) {
    const { width } = this.#shape;
    for (let size = this.#reach; ; size *= 2) {
      const limit = Math.min(end, start + size);
      const text = this.text.slice(start, limit);
      const fits = this.#measure(trimmed(text)) <= width;
      if (fits && limit === end) return end;
      if (fits) continue;
      const stops = Array.from(graphemes.segment(text), ({ index, segment }) => index + segment.length);
      // The only character may go on after the limit.
      if (stops.length < 2 && limit < end) continue;
      let [low, high] = [0, stops.length - 1];
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (this.#measure(text.slice(0, stops[middle])) <= width) low = middle;
        else high = middle - 1;
      }
      const length = stops[low] ?? text.length;
      this.#reach = length + 8;
      return start + length;
    }
  }
  /** The row that a place is on. Where a row goes on in the next one it is on both, and `before` takes the first. */
  lineOf(offset: number, before = false) {
    const index = Math.max(
      0,
      this.lines.findLastIndex((line) => line.start <= offset),
    );
    return before && this.ends(offset, index - 1) ? index - 1 : index;
  }
  /** Whether a place is where a row goes on in the next one. */
  ends(offset: number, row: number) {
    return this.lines[row]?.end === offset && this.lines[row + 1]?.start === offset;
  }
  /** Distance of the place before `offset` from the left of the content box. */
  x(offset: number, index = this.lineOf(offset)) {
    const line = this.lines[index];
    if (!line) return 0;
    const before = this.#measure(this.text.slice(line.start, Math.min(offset, line.end)));
    return line.x + (this.#shape.rtl ? line.width - before : before);
  }
  /** The nearest place between characters. `row` counts lines and may be outside them. */
  offset(x: number, row: number) {
    const index = Math.max(0, Math.min(this.lines.length - 1, Math.floor(row)));
    const line = this.lines[index];
    if (!line) return 0;
    const stops = [line.start];
    for (const { index: at, segment } of graphemes.segment(this.text.slice(line.start, line.end)))
      stops.push(line.start + at + segment.length);
    const sign = this.#shape.rtl ? -1 : 1;
    let low = 0;
    let high = stops.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      const middle = (this.x(stops[mid] ?? 0, index) + this.x(stops[mid + 1] ?? 0, index)) / 2;
      if (sign * x < sign * middle) high = mid;
      else low = mid + 1;
    }
    return stops[low] ?? line.start;
  }
  /** Boxes as [x, line, width] for what is selected on each line. */
  range(start: number, end: number): [x: number, line: number, width: number][] {
    const boxes: [number, number, number][] = [];
    for (const [index, line] of this.lines.entries()) {
      const from = Math.max(start, line.start);
      const to = Math.min(end, line.end);
      if (from > to || (from === to && !(end > line.end && start <= line.end))) continue;
      const [a, b] = [this.x(from, index), this.x(to, index)];
      // A selected newline shows as a sliver, so that an empty line is visible.
      const newline = end > line.end && this.text[line.end] === '\n' ? 4 : 0;
      if (a !== b || newline) boxes.push([Math.min(a, b), index, Math.abs(a - b) + newline]);
    }
    return boxes;
  }
}

/** The word, or run of spaces or punctuation, at an offset. */
export function wordAt(text: string, offset: number): [start: number, end: number] {
  const found = words.segment(text).containing(Math.min(offset, text.length - 1));
  return found ? [found.index, found.index + found.segment.length] : [offset, offset];
}
/** The lines of text between newlines around an offset. */
export function paragraphAt(text: string, offset: number): [start: number, end: number] {
  const end = text.indexOf('\n', offset);
  // Before the first character there is nothing to search, but a negative place counts as the first one.
  return [offset ? text.lastIndexOf('\n', offset - 1) + 1 : 0, end < 0 ? text.length : end];
}
