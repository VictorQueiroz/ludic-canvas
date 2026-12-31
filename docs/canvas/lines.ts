import { advance, type Face } from './fonts.ts';

/** How one stretch of a paragraph is set. Equal styles are the same object. */
export interface RunStyle {
  face: Face;
  size: number;
  /** Letter spacing in CSS pixels. */
  tracking: number;
  /** Extra room around the stretch, such as an inline code chip's padding. */
  inset: number;
}
export interface Run<Style extends RunStyle> {
  x: number;
  width: number;
  text: string;
  style: Style;
}
export interface Line<Style extends RunStyle> {
  width: number;
  runs: Run<Style>[];
}

/** Whether a line may end between two characters, following the browser's rules for Latin text. */
function breaks(before: string, after: string, earlier: string) {
  if (before === ' ') return after !== ' ';
  if (after === ' ') return false;
  if (after === '—' || before === '—') return true;
  if (before === '–') return true;
  return before === '-' && /[\p{L}\p{N}]/u.test(earlier) && /\p{L}/u.test(after);
}

/** Sets text into lines no wider than `limit`, where `styleAt` gives the style at a UTF-16 index. */
export function setLines<Style extends RunStyle>(
  text: string,
  styleAt: (index: number) => Style,
  limit = Infinity,
): Line<Style>[] {
  const styles = Array.from(text, (_, index) => styleAt(index));
  const lead = styles.map((style, index) => (styles[index - 1] === style ? 0 : style.inset));
  const tail = styles.map((style, index) => (styles[index + 1] === style ? 0 : style.inset));
  // Every width below is a difference between two of these edges.
  const edges = [0];
  for (const [index, style] of styles.entries()) {
    const code = text.charCodeAt(index);
    const width = code === 10 ? 0 : advance(style.face, code) * style.size + style.tracking;
    edges.push(at(edges, index) + at(lead, index) + width + at(tail, index));
  }
  const lines: Line<Style>[] = [];
  const push = (from: number, to: number) => {
    let end = to;
    while (end > from && text[end - 1] === ' ') end--;
    const runs: Run<Style>[] = [];
    let start = from;
    for (const [offset, style] of styles.slice(from, end).entries()) {
      const next = from + offset + 1;
      if (next < end && styles[next] === style) continue;
      const x = at(edges, start) - at(edges, from) + at(lead, start);
      const right = at(edges, next) - at(edges, from) - at(tail, next - 1);
      runs.push({ x, width: right - x, text: text.slice(start, next), style });
      start = next;
    }
    lines.push({ width: at(edges, end) - at(edges, from), runs });
  };
  let start = 0;
  let candidate = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '\n') {
      push(start, index);
      start = candidate = index + 1;
      continue;
    }
    if (index > start && breaks(text[index - 1] ?? '', text[index] ?? '', text[index - 2] ?? '')) candidate = index;
    // Spaces hang past the edge instead of moving to the next line.
    if (text[index] === ' ' || at(edges, index + 1) - at(edges, start) <= limit + 0.01 || index === start) continue;
    const end = candidate > start ? candidate : index;
    push(start, end);
    start = end;
    if (candidate < start) candidate = start;
  }
  push(start, text.length);
  return lines;
}
const at = (list: readonly number[], index: number) => list[index] ?? 0;
