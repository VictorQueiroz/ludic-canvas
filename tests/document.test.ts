import { expect, test } from 'vitest';
import { createDocument, type TextDocument } from '../src/document.ts';

function all(doc: TextDocument) {
  const { version } = doc;
  return doc.slice({ row: 0, offset: 0, version }, { row: doc.length, offset: 0, version });
}

test('small appends leave earlier snapshots alone', () => {
  const doc = createDocument(['first']);
  const id = doc.rowId(0);
  for (let i = 0; i < 10000; i++) doc.append([String(i)]);
  expect(doc.length).toBe(10001);
  expect(doc.rowId(0)).toBe(id);
  expect(doc.text(10000)).toBe('9999');
  expect(doc.text(512)).toBe('511');
  for (let i = 0; i < 40; i++) doc.append([String(i).repeat(2000)]);
  expect(doc.text(0) + doc.text(10040).slice(0, 4)).toBe('first3939');
  expect(all(doc).length).toBe(5 + 38890 + 140000 + 10040);
});

test('owns the given range, compacts below half and releases unused chunks', () => {
  const bytes = new Uint8Array([0, 97, 98, 99, 100, 0]).subarray(1, 5);
  const ends = new Uint32Array([1, 2, 2, 3, 4]);
  const doc = createDocument({ bytes, ends });
  bytes.fill(0);
  ends.fill(0);
  expect(all(doc)).toBe('a\nb\n\nc\nd');
  const id = doc.rowId(4);
  doc.replace(0, 2, []);
  expect(doc.byteLength).toBe(4);
  doc.replace(1, 1, ['XY']);
  expect(doc.byteLength).toBe(3);
  expect(doc.rowId(2)).toBe(id);
  expect(all(doc)).toBe('\nXY\nd');
  doc.replace(2, 1, []);
  expect(doc.byteLength).toBe(3);
  doc.append(['x'.repeat(40000)]);
  expect(doc.byteLength).toBe(40003);
  doc.replace(2, 1, []);
  expect(doc.byteLength).toBe(3);
  doc.replace(0, 0, ['a']);
  doc.replace(2, 1, ['z']);
  expect(all(doc)).toBe('a\n\nz');
});

test('UTF-8 rows, malformed prefixes and byte offsets', () => {
  const rows = ['مرحبا', 'မြန်မာ', 'A😀B', '\ud800x\udfff', '\ufeff'];
  const doc = createDocument(rows);
  for (const [i, s] of rows.entries()) {
    expect(doc.rowBytes(i)).toBe(new TextEncoder().encode(s).length);
    expect(doc.text(i)).toBe(new TextDecoder('utf-8', { ignoreBOM: true }).decode(new TextEncoder().encode(s)));
  }
  const p = (row: number, offset: number) => ({ row, offset, version: doc.version });
  expect(doc.slice(p(2, 3), p(2, 5))).toBe('😀');
  expect(doc.slice(p(0, 1), p(1, 4))).toBe('مرحبا\nမ');
  const bytes = new Uint8Array([0xe0, 0x80, 0xed, 0xa0, 0xf4, 0x90, 0xc0, 0xff, 0xe1, 0x81, 0x80]);
  doc.append({ bytes, ends: new Uint32Array([10, 11]) });
  expect(doc.text(5)).toBe(new TextDecoder().decode(bytes.subarray(0, 10)));
  expect(doc.text(6)).toBe('�');
  expect(doc.map(p(5, 9)).offset).toBe(8);
});

test('invalid edits do not publish or mutate', () => {
  const doc = createDocument(['a', 'b']);
  const version = doc.version;
  let calls = 0;
  doc.subscribe(() => calls++);
  for (const [first, count] of [
    [-1, 0],
    [3, 0],
    [1, 2],
    [0, -1],
    [0.5, 0],
    [0, NaN],
  ] as const)
    expect(() => doc.replace(first, count, ['c'])).toThrow(RangeError);
  for (const ends of [[2, 1, 2], [3], [1], []])
    expect(() => doc.replace(0, 2, { bytes: new Uint8Array(2), ends: new Uint32Array(ends) })).toThrow(RangeError);
  doc.append([]);
  expect([doc.version, doc.length, doc.byteLength, all(doc), calls]).toEqual([version, 2, 2, 'a\nb', 0]);
});

test('maps through edits and rejects expired positions', () => {
  const doc = createDocument(['ab', 'cd', 'ef', 'gh']);
  const p = (row: number) => ({ row, offset: 1, version: 1 });
  doc.replace(1, 2, ['x']);
  doc.replace(1, 0, ['y', 'z']);
  doc.replace(4, 0, ['q']);
  expect(doc.map(p(0))).toEqual({ ...p(0), version: 4 });
  expect(doc.map(p(2))).toEqual({ row: 3, offset: 0, version: 4 });
  expect(doc.map(p(3))).toEqual({ row: 5, offset: 1, version: 4 });
  expect(doc.slice(p(1), p(3))).toBe('x\nq\ng');
  for (let i = 0; i < 253; i++) doc.append(['']);
  expect(doc.map(p(3)).row).toBe(5);
  doc.append(['']);
  expect(() => doc.map(p(3))).toThrow(RangeError);
  expect(() => doc.map({ ...p(0), version: doc.version + 1 })).toThrow(RangeError);
});

test('nested writes, unsubscribe and final disposal notification', () => {
  const doc = createDocument();
  const seen: number[] = [];
  const off = doc.subscribe(() => {
    off();
    doc.append(['nested']);
  });
  doc.subscribe(() => seen.push(doc.length));
  doc.append(['start']);
  expect(all(doc)).toBe('start\nnested');
  doc.dispose();
  doc.dispose();
  expect(seen).toEqual([2, 0]);
  expect([doc.version, doc.length, doc.byteLength, doc.text(0), doc.rowBytes(0), doc.rowId(0)]).toEqual([
    3,
    0,
    0,
    '',
    0,
    0,
  ]);
  expect(() => doc.append([])).toThrow();
  expect(() => doc.replace(0, 0, [])).toThrow();
});

test('a listener that throws keeps no other from hearing', () => {
  const doc = createDocument();
  const seen: number[] = [];
  doc.subscribe(() => {
    throw new Error('broken');
  });
  doc.subscribe(() => {
    seen.push(doc.length);
    if (doc.length === 1) doc.append(['nested']);
  });
  expect(() => doc.append(['a'])).toThrow('broken');
  expect(all(doc)).toBe('a\nnested');
  expect(() => doc.dispose()).toThrow('broken');
  doc.dispose();
  expect(seen).toEqual([1, 2, 0]);
});

test('reads its input once, before anything is checked or changed', () => {
  const doc = createDocument(['A', 'B']);
  const ends = Uint32Array.of(1);
  ends.entries = () => {
    throw new Error('read again');
  };
  doc.replace(0, 1, { bytes: Uint8Array.of(97), ends });
  expect(all(doc)).toBe('a\nB');
  const late = {
    get bytes() {
      doc.append(['first']);
      return Uint8Array.of(98);
    },
    ends: Uint32Array.of(1),
  };
  doc.append(late);
  expect(all(doc)).toBe('a\nB\nfirst\nb');
  const input = {
    get bytes() {
      doc.dispose();
      return Uint8Array.of(65);
    },
    ends: Uint32Array.of(1),
  };
  expect(() => doc.replace(0, 2, input)).toThrow('disposed');
  expect([doc.length, doc.byteLength]).toEqual([0, 0]);
});

test('keeps rows while the index shrinks', () => {
  const doc = createDocument(Array.from({ length: 5000 }, (_, i) => String(i)));
  const id = doc.rowId(4999);
  doc.replace(1, 4998, []);
  doc.append(['end']);
  expect(all(doc)).toBe('0\n4999\nend');
  expect(doc.rowId(1)).toBe(id);
});

test('seeded edits match a string array', () => {
  let seed = 0x1a44;
  const random = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * max);
  };
  const doc = createDocument();
  const rows: string[] = [];
  for (let i = 0; i < 4000; i++) {
    const first = random(rows.length + 1);
    const count = random(Math.min(5, rows.length - first) + 1);
    const insert = Array.from({ length: random(5) }, () => (random(4) ? 'မြ😀' + random(100) : ''));
    rows.splice(first, count, ...insert);
    if (first === doc.length) doc.append(insert);
    else doc.replace(first, count, insert);
    expect(all(doc)).toBe(rows.join('\n'));
    expect(doc.length).toBe(rows.length);
    const live = new TextEncoder().encode(rows.join('')).length;
    expect(doc.byteLength).toBeGreaterThanOrEqual(live);
    expect(doc.byteLength).toBeLessThanOrEqual(live * 2);
  }
});
