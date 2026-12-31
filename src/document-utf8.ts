import type { DocumentRows } from './document.ts';

// Portable hosts need not provide the Encoding API. Size the chunk before writing it.
export function encodeRows(rows: readonly string[]): DocumentRows {
  const ends = new Uint32Array(rows.length);
  let size = 0;
  for (const [i, row] of rows.entries()) {
    for (const char of row) {
      const cp = char.codePointAt(0) ?? 0;
      size += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
    }
    if (size > 0xffffffff) throw new RangeError('Row batch exceeds 32-bit offsets');
    ends[i] = size;
  }
  const bytes = new Uint8Array(size);
  let i = 0;
  for (const row of rows) {
    for (const char of row) {
      let cp = char.codePointAt(0) ?? 0;
      if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
      if (cp < 128) {
        bytes[i++] = cp;
        continue;
      }
      const extra = cp < 2048 ? 1 : cp < 65536 ? 2 : 3;
      bytes[i++] = (extra === 1 ? 0xc0 : extra === 2 ? 0xe0 : 0xf0) | (cp >> (6 * extra));
      for (let shift = 6 * (extra - 1); shift >= 0; shift -= 6) bytes[i++] = 0x80 | ((cp >> shift) & 63);
    }
  }
  return { bytes, ends };
}

// Negative widths mark malformed prefixes. Reprocess the offending byte separately.
function width(bytes: Uint8Array, i: number): number {
  const lead = bytes[i] ?? 0;
  if (lead < 128) return 1;
  if (lead < 0xc2 || lead > 0xf4) return -1;
  const min = lead === 0xe0 ? 0xa0 : lead === 0xf0 ? 0x90 : 0x80;
  const max = lead === 0xed ? 0x9f : lead === 0xf4 ? 0x8f : 0xbf;
  const second = bytes[i + 1] ?? 0;
  if (second < min || second > max) return -1;
  if (lead < 0xe0) return 2;
  if (((bytes[i + 2] ?? 0) & 0xc0) !== 0x80) return -2;
  if (lead < 0xf0) return 3;
  return ((bytes[i + 3] ?? 0) & 0xc0) === 0x80 ? 4 : -3;
}

export function boundary(bytes: Uint8Array, offset: number): number {
  if (offset >= bytes.length) return bytes.length;
  let start = offset;
  while (start > 0 && start > offset - 3 && ((bytes[start] ?? 0) & 0xc0) === 0x80) start--;
  return start + Math.abs(width(bytes, start)) > offset ? start : offset;
}

// Share a bounded buffer across rows so a full slice needs no string per row.
export function decode(rows: Iterable<Uint8Array>): string {
  const points: number[] = [];
  let result = '';
  function push(cp: number) {
    points.push(cp);
    if (points.length === 1024) {
      result += String.fromCodePoint(...points);
      points.length = 0;
    }
  }
  let first = true;
  for (const bytes of rows) {
    if (!first) push(10);
    first = false;
    for (let i = 0; i < bytes.length;) {
      const n = width(bytes, i);
      let cp = n < 0 ? 0xfffd : (bytes[i] ?? 0);
      if (n > 1) {
        cp &= 0x7f >> n;
        for (let j = 1; j < n; j++) cp = (cp << 6) | ((bytes[i + j] ?? 0) & 63);
      }
      push(cp);
      i += Math.abs(n);
    }
  }
  return result + String.fromCodePoint(...points);
}
