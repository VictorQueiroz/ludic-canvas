import { boundary, decode, encodeRows } from './document-utf8.ts';

export interface DocumentRows {
  bytes: Uint8Array;
  /** Exclusive cumulative UTF-8 byte ends. Equal ends represent empty rows. */
  ends: Uint32Array;
}

export interface DocumentPosition {
  row: number;
  /** UTF-8 bytes from the start of this row. */
  offset: number;
  version: number;
}

export interface TextDocument {
  readonly length: number;
  readonly version: number;
  /** Bytes written to retained chunks, including gaps until compaction. */
  readonly byteLength: number;
  append(rows: DocumentRows | readonly string[]): void;
  replace(first: number, count: number, rows: DocumentRows | readonly string[]): void;
  dispose(): void;
  text(row: number): string;
  rowBytes(row: number): number;
  /** Stable useSyncExternalStore snapshot for a surviving row; zero if absent. */
  rowId(row: number): number;
  /** End-exclusive, with LF between rows. Use row length and offset zero for EOF. */
  slice(from: DocumentPosition, to: DocumentPosition): string;
  /** Throws RangeError for versions outside the last 256 edits. */
  map(position: DocumentPosition): DocumentPosition;
  subscribe(listener: () => void): () => void;
}

interface Chunk {
  bytes: Uint8Array;
  /** How much is written. The rest is room for the next small write. */
  used: number;
  live: number;
}

// One line at a time must not cost a typed array each.
const sharedChunk = 32768;

function own(rows: DocumentRows | readonly string[]): DocumentRows {
  if (!('ends' in rows)) return encodeRows(rows);
  const bytes = new Uint8Array(rows.bytes);
  const ends = new Uint32Array(rows.ends);
  let start = 0;
  for (const end of ends) {
    if (end < start || end > bytes.length) throw new RangeError('Invalid row end');
    start = end;
  }
  if (start !== bytes.length) throw new RangeError('Unindexed bytes');
  return { bytes, ends };
}

const empty = new Uint8Array();
const historyLimit = 256;

/** Own UTF-8 rows without retaining input arrays or decoded strings. */
export function createDocument(rows: DocumentRows | readonly string[] = []): TextDocument {
  let length = 0,
    version = 0,
    byteLength = 0,
    nextId = 1,
    open = 0;
  let disposed = false,
    notifying = false;
  const listeners = new Set<() => void>();
  const history: { first: number; count: number; added: number }[] = [];
  const chunks = new Map<number, Chunk>();
  let ids = new Float64Array(),
    keys = new Float64Array(),
    starts = new Uint32Array(),
    sizes = new Uint32Array();

  function rowBytes(row: number) {
    return row < length ? (sizes[row] ?? 0) : 0;
  }
  function data(row: number): Uint8Array {
    const start = starts[row] ?? 0;
    return chunks.get(keys[row] ?? 0)?.bytes.subarray(start, start + rowBytes(row)) ?? empty;
  }

  function resize(capacity: number) {
    const columns = [ids, keys, starts, sizes] as const;
    ids = new Float64Array(capacity);
    keys = new Float64Array(capacity);
    starts = new Uint32Array(capacity);
    sizes = new Uint32Array(capacity);
    ids.set(columns[0].subarray(0, length));
    keys.set(columns[1].subarray(0, length));
    starts.set(columns[2].subarray(0, length));
    sizes.set(columns[3].subarray(0, length));
  }

  function remove(first: number, count: number) {
    const compact = new Map<number, Chunk>();
    for (let row = first; row < first + count; row++) {
      const key = keys[row] ?? 0;
      const chunk = chunks.get(key);
      if (!chunk) continue;
      chunk.live -= rowBytes(row);
      if (!chunk.live) {
        chunks.delete(key);
        byteLength -= chunk.used;
        compact.delete(key);
      } else if (chunk.live * 2 < chunk.used) compact.set(key, chunk);
    }
    if (!compact.size) return;
    // Repack all sparse chunks in one index pass, preserving row identities.
    for (const [key, chunk] of compact) {
      byteLength -= chunk.used - chunk.live;
      chunks.set(key, { bytes: new Uint8Array(chunk.live), used: chunk.live, live: 0 });
    }
    for (let row = 0; row < length; row++) {
      if (row >= first && row < first + count) continue;
      const key = keys[row] ?? 0;
      const source = compact.get(key);
      const target = chunks.get(key);
      if (!source || !target) continue;
      const start = starts[row] ?? 0;
      target.bytes.set(source.bytes.subarray(start, start + rowBytes(row)), target.live);
      starts[row] = target.live;
      target.live += rowBytes(row);
    }
  }

  /** Returns the chunk that holds the bytes. They end where its written part does. */
  function store(bytes: Uint8Array): number {
    const chunk = chunks.get(open);
    const used = (chunk?.used ?? 0) + bytes.length;
    if (!chunk || used > sharedChunk) {
      if (!bytes.length) return 0;
      chunks.set(nextId, { bytes, used: bytes.length, live: bytes.length });
      return (open = nextId);
    }
    if (used > chunk.bytes.length) {
      const grown = new Uint8Array(Math.min(sharedChunk, Math.max(used, chunk.bytes.length * 2)));
      grown.set(chunk.bytes);
      chunk.bytes = grown;
    }
    chunk.bytes.set(bytes, chunk.used);
    chunk.used = used;
    chunk.live += bytes.length;
    return open;
  }

  function notify() {
    if (notifying) return;
    notifying = true;
    // The write stands whatever a listener does, so the others still have to hear of it.
    const errors: unknown[] = [];
    try {
      // Finish nested writes in a fresh pass rather than recursing on the listener stack.
      let seen;
      do {
        seen = version;
        for (const listener of [...listeners]) {
          if (version !== seen) break;
          if (!listeners.has(listener)) continue;
          try {
            listener();
          } catch (error) {
            errors.push(error);
          }
        }
      } while (seen !== version);
    } finally {
      notifying = false;
      if (disposed) listeners.clear();
    }
    if (errors.length) throw errors[0];
  }

  // Reading the input can run a getter that writes, so callers read it before they look at the rows.
  function write(first: number, count: number, { bytes, ends }: DocumentRows) {
    if (disposed) throw new Error('Document disposed');
    if (!Number.isInteger(first) || !Number.isInteger(count) || first < 0 || count < 0 || first + count > length)
      throw new RangeError('Invalid row range');
    const added = ends.length;
    if (!count && !added) return;
    const total = length - count + added;
    if (total > ids.length) {
      resize(Math.max(total, ids.length * 2, 8));
    }
    if (count) remove(first, count);
    if (first + count < length && added !== count) {
      for (const column of [ids, keys, starts, sizes]) column.copyWithin(first + added, first + count, length);
    }
    const key = store(bytes);
    byteLength += bytes.length;
    const base = (chunks.get(key)?.used ?? 0) - bytes.length;
    let start = 0;
    for (const [i, end] of ends.entries()) {
      const row = first + i;
      ids[row] = nextId++;
      keys[row] = key;
      starts[row] = base + start;
      sizes[row] = end - start;
      start = end;
    }
    length = total;
    if (length * 4 < ids.length && ids.length > 8) resize(Math.max(length * 2, 8));
    if (history.length === historyLimit) history.shift();
    history.push({ first, count, added });
    version++;
    notify();
  }

  function map({ row, offset, version: previous }: DocumentPosition): DocumentPosition {
    const since = history.length + previous - version;
    if (!Number.isInteger(previous) || since < 0 || since > history.length)
      throw new RangeError('Unavailable document version');
    if (!Number.isInteger(row) || row < 0 || !Number.isInteger(offset) || offset < 0)
      throw new RangeError('Invalid position');
    for (let i = since; i < history.length; i++) {
      const change = history[i];
      if (!change || row < change.first) continue;
      if (row >= change.first + change.count) row += change.added - change.count;
      else {
        row = change.first;
        offset = 0;
      }
    }
    if (row > length) throw new RangeError('Invalid row');
    return { row, offset: boundary(row === length ? empty : data(row), offset), version };
  }

  function* range(a: DocumentPosition, b: DocumentPosition) {
    for (let row = a.row; row <= b.row && row < length; row++) {
      const bytes = data(row);
      yield row === a.row || row === b.row
        ? bytes.subarray(row === a.row ? a.offset : 0, row === b.row ? b.offset : undefined)
        : bytes;
    }
  }

  write(0, 0, own(rows));
  return {
    get length() {
      return length;
    },
    get version() {
      return version;
    },
    get byteLength() {
      return byteLength;
    },
    map,
    rowBytes,
    append(input) {
      const added = own(input);
      write(length, 0, added);
    },
    replace(first, count, input) {
      write(first, count, own(input));
    },
    rowId(row) {
      return row < length ? (ids[row] ?? 0) : 0;
    },
    text(row) {
      return row < length ? decode([data(row)]) : '';
    },
    slice(from, to) {
      return decode(range(map(from), map(to)));
    },
    subscribe(listener) {
      if (!disposed) listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      chunks.clear();
      ids = keys = new Float64Array();
      starts = sizes = new Uint32Array();
      length = byteLength = history.length = 0;
      version++;
      notify();
    },
  };
}
