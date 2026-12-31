import { present } from '../present.ts';
import type { ItemKey } from './keys.ts';
import type { ScrollAlignment } from './range.ts';

/** Fenwick sums of row pitches, including the gap after each row. */
export class Heights {
  readonly positions = new Map<ItemKey, number>();
  readonly measured = new Map<ItemKey, number>();
  readonly tree: Float64Array;
  readonly keys: ItemKey[];
  readonly estimates: number[];
  readonly gap: number;
  readonly padding: number;
  constructor(keys: ItemKey[], estimates: number[], gap: number, padding: number, prior?: Heights) {
    this.keys = keys;
    this.estimates = estimates;
    this.gap = gap;
    this.padding = padding;
    if (![gap, padding].every((n) => Number.isFinite(n) && n >= 0)) throw new Error('Invalid flow spacing');
    this.tree = new Float64Array(keys.length + 1);
    keys.forEach((key, i) => {
      if (typeof key !== 'string' && !Number.isFinite(key)) throw new Error('Invalid virtual item key');
      if (this.positions.has(key)) throw new Error('Duplicate virtual item key: ' + key);
      this.positions.set(key, i);
      const estimate = present(estimates[i]);
      if (!Number.isFinite(estimate) || estimate <= 0)
        throw new Error('estimateItemHeight must be positive and finite');
      const height = prior?.measured.get(key);
      if (height !== undefined) this.measured.set(key, height);
      // Forward the completed block to its parent for a linear build.
      const j = i + 1,
        parent = j + (j & -j);
      this.tree[j] = (this.tree[j] ?? 0) + (height ?? estimate) + gap;
      if (parent < this.tree.length) this.tree[parent] = (this.tree[parent] ?? 0) + this.tree[j];
    });
    if (!Number.isFinite(this.total)) throw new Error('Invalid flow extent');
  }
  get total() {
    return this.top(this.keys.length) + this.padding - (this.keys.length ? this.gap : 0);
  }
  top(index: number) {
    let y = this.padding;
    for (let i = index; i > 0; i -= i & -i) y += this.tree[i] ?? 0;
    return y;
  }
  height(i: number) {
    return this.measured.get(present(this.keys[i])) ?? present(this.estimates[i]);
  }
  measure(i: number, height: number) {
    const delta = height - this.height(i);
    this.measured.set(present(this.keys[i]), height);
    if (!delta) return;
    for (let j = i + 1; j < this.tree.length; j += j & -j) this.tree[j] = (this.tree[j] ?? 0) + delta;
  }
  invalidate() {
    for (const key of this.measured.keys()) {
      const i = present(this.positions.get(key));
      this.measure(i, present(this.estimates[i]));
    }
    this.measured.clear();
  }
  // Number of rows ending at or before y. In a gap, prefer the next row.
  first(y: number) {
    let i = 0,
      sum = this.padding - this.gap;
    for (let bit = 2 ** Math.floor(Math.log2(this.keys.length)); bit >= 1; bit /= 2) {
      const j = i + bit,
        next = sum + (this.tree[j] ?? Infinity);
      if (next <= y) {
        i = j;
        sum = next;
      }
    }
    return i;
  }
  range(from: number, to: number) {
    const start = this.first(from),
      last = this.first(to);
    return { start, end: last < this.keys.length && this.top(last) < to ? last + 1 : last };
  }
  anchor(offset: number, next: Heights) {
    const i = Math.min(this.keys.length - 1, this.first(offset));
    // Only data replacement can lose the anchor. Prefer the next survivor.
    for (let d = 0; d < this.keys.length; d++) {
      for (const old of [i + d, i - d]) {
        const key = this.keys[old];
        if (key === undefined) continue;
        const index = next.positions.get(key);
        if (index !== undefined) return { index, within: offset - this.top(old) };
      }
    }
  }
  align(i: number, viewport: number, offset: number, align: ScrollAlignment) {
    const top = this.top(i),
      height = this.height(i),
      end = top + height - viewport;
    if (align === 'start') return top;
    if (align === 'end') return end;
    if (align === 'center') return (top + end) / 2;
    if (top <= offset && offset <= end) return offset;
    return top < offset ? top : end > offset ? end : offset;
  }
}
