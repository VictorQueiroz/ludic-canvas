import type { CharSpot, PlacedChar, ResolvedChar, TextStyle } from './font.ts';

export interface Scalar {
  code: number;
  start: number;
  end: number;
  emphasis: boolean;
  spot?: CharSpot;
}

// These controls affect boundaries, not glyph choice or tracking.
export function invisible(code: number) {
  return (
    code === 0xad ||
    code === 0x200b ||
    code === 0x200c ||
    code === 0x200d ||
    (code >= 0xfe00 && code <= 0xfe0f) ||
    (code >= 0xe0020 && code <= 0xe007f) ||
    (code >= 0xe0100 && code <= 0xe01ef)
  );
}

const space = (c: number) => c === 32 || c === 9 || c === 0x3000;
const regional = (c: number) => c >= 0x1f1e6 && c <= 0x1f1ff;
const extending = (c: number) =>
  (c >= 0x300 && c <= 0x36f) ||
  (c >= 0x1ab0 && c <= 0x1aff) ||
  (c >= 0x1dc0 && c <= 0x1dff) ||
  (c >= 0x20d0 && c <= 0x20ff) ||
  (c >= 0xfe20 && c <= 0xfe2f) ||
  (c >= 0x1f3fb && c <= 0x1f3ff) ||
  c === 0x3099 ||
  c === 0x309a ||
  c === 0xff9e ||
  c === 0xff9f;

const east = (c: number) =>
  (c >= 0x2e80 && c <= 0x9fff) ||
  (c >= 0xac00 && c <= 0xd7af) ||
  (c >= 0xff00 && c <= 0xffef) ||
  (c >= 0x20000 && c <= 0x3ffff);
const letter = (c: number) => /\p{L}/u.test(String.fromCodePoint(c));
const word = (c: number) => /[\p{L}\p{N}]/u.test(String.fromCodePoint(c));
function opportunity(a: number, b: number, before: number | undefined) {
  // A hyphen ends a line inside a word, but stays with a number or an option after it.
  if (a === 45) return before !== undefined && word(before) && letter(b);
  if (space(a) || a === 0x2010 || a === 0xf0b) return true;
  // An em dash can end or start a line; an en dash can only end one.
  if (a === 0x2014 || a === 0x2013 || b === 0x2014) return true;
  return (
    (east(a) || east(b)) &&
    !'（「｢『【《〈〔［｛“‘('.includes(String.fromCodePoint(a)) &&
    !'｡｣､･ｧｨｩｪｫｬｭｮｯｰ、。，．！？：；）」』】》〉〕］｝”’ー・ゎゕゖヮヵヶぁぃぅぇぉっゃゅょァィゥェォッャュョ,.!?%)'.includes(
      String.fromCodePoint(b),
    )
  );
}

interface Cluster {
  code: number;
  // One base character, then what joins it.
  first: PlacedChar;
  chars: PlacedChar[];
  // A space can anchor visible combining marks or joined glyphs. Only
  // an entirely blank cluster may overflow temporarily and be trimmed.
  blank: boolean;
  after?: Scalar;
}

/** Greedy atlas breaks operate on source scalars, not their fallback glyphs.
 * Group common combining and emoji sequences without expecting host segmentation. */
export function wrapParagraph(
  scalars: Scalar[],
  policy: NonNullable<TextStyle['wrap']>,
  maxWidth: number,
  hyphenAt: (spot: CharSpot | undefined) => number | undefined,
  resolve: (code: number, scalar: Pick<Scalar, 'emphasis' | 'spot'>) => ResolvedChar,
  advance: (previous: ResolvedChar | undefined, char: ResolvedChar) => number,
  append: (char: PlacedChar) => void,
  nextLine: (start: number) => void,
) {
  const units: Cluster[] = [];
  let linked = false;
  for (const s of scalars) {
    const c = s.code;
    const last = units.at(-1);
    if (invisible(c)) {
      if (c === 0xad || c === 0x200b) {
        if (last) last.after = s;
        linked = false;
      } else if (last && !last.after) {
        (last.chars.at(-1) ?? last.first).end = s.end;
        if (c === 0x200d) linked = true;
      }
      continue;
    }
    const char: PlacedChar = { ...resolve(c === 9 ? 32 : c, s), start: s.start, end: s.end };
    if (
      last &&
      !last.after &&
      (linked || extending(c) || (regional(c) && regional(last.code) && last.chars.length === 1))
    ) {
      last.blank &&= space(c);
      last.chars.push({ ...char, joined: true });
    } else units.push({ code: c, first: char, chars: [char], blank: space(c) });
    linked = false;
  }
  let start = 0;
  while (start < units.length) {
    let width = 0;
    let previous: ResolvedChar | undefined;
    let stop = policy === 'none' || maxWidth === Infinity ? units.length : start;
    let preferred = start;
    let suffix: PlacedChar | undefined;
    for (; stop < units.length; stop++) {
      const unit = units[stop];
      if (!unit) break;
      const before = units[stop - 1];
      if (
        stop > start &&
        before &&
        !unit.blank &&
        (policy === 'anywhere' || before.after || opportunity(before.code, unit.code, units[stop - 2]?.code))
      ) {
        const soft = before.after;
        const hyphen = soft?.code === 0xad ? hyphenAt(soft.spot) : undefined;
        const marker =
          soft && hyphen !== undefined
            ? {
                ...resolve(hyphen, {
                  emphasis: soft.emphasis,
                  ...(soft.spot ? { spot: { ...soft.spot, lead: 0, tail: 0 } } : {}),
                }),
                start: soft.start,
                end: soft.end,
                discretionary: true,
              }
            : undefined;
        if (!marker || width + advance(previous, marker) <= maxWidth + 0.01) {
          preferred = stop;
          suffix = marker;
        }
      }
      for (const char of unit.chars) {
        width += advance(previous, char);
        previous = char;
      }
      if (stop > start && !unit.blank && width > maxWidth + 0.01) {
        if (preferred > start) stop = preferred;
        break;
      }
    }
    let end = stop;
    while (end > start && units[end - 1]?.blank) end--;
    for (const unit of units.slice(start, end)) for (const char of unit.chars) append(char);
    if (stop === preferred && suffix) append(suffix);
    start = stop;
    const next = units[start];
    if (next) nextLine(next.first.start);
  }
}
