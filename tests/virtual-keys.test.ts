import assert from 'node:assert/strict';
import { describe, test } from 'vitest';
import { ItemIndex } from '../src/virtual/keys.ts';
import { nth } from './support/narrow.ts';

const rows = (keys: (string | number)[]) => keys.map((key) => ({ key, off: false }));
const keyOf = (row: { key: string | number }) => row.key;
const offOf = (row: { off: boolean }) => row.off;

describe('ItemIndex', () => {
  test('lists the enabled rows and each row’s place among them', () => {
    const items = rows(['a', 'b', 'c', 'd']);
    nth(items, 1).off = true;
    const index = new ItemIndex(items, keyOf, offOf, false);
    assert.deepEqual([...index.enabled], [0, 2, 3]);
    assert.deepEqual([...index.positions], [0, -1, 1, 2]);
    assert.ok(index.isEnabled(2) && !index.isEnabled(1) && !index.isEnabled(undefined) && !index.isEnabled(9));
    assert.equal(new ItemIndex(items, keyOf, offOf, true).enabled.length, 0);
  });

  test('finds keys, telling 1 from "1", and misses unknown ones', () => {
    const index = new ItemIndex(rows(['x', 1, '1', 'y']), keyOf, undefined, false);
    assert.equal(index.indexOf(1), 1);
    assert.equal(index.indexOf('1'), 2);
    assert.equal(index.indexOf('y'), 3);
    assert.equal(index.indexOf('z'), undefined);
    assert.equal(index.indexOf(undefined), undefined);
  });

  test('tracking a pointer or focus target avoids searching from the start on the next render', () => {
    const items = rows(Array.from({ length: 1000 }, (_, at) => `k${at}`));
    let reads = 0;
    const index = new ItemIndex(
      items,
      (row) => {
        reads++;
        return row.key;
      },
      undefined,
      false,
    );
    // Cross the cache bound while the previous focus and new pointer are both followed.
    let active = index.track(900);
    for (let at = 901; at < items.length; at++) {
      const pointer = index.track(at);
      assert.equal(index.indexOf(active), at - 1);
      assert.equal(index.indexOf(pointer), at);
      active = pointer;
    }
    assert.equal(reads, 100);
  });

  test('a key that moved is found again from where it was', () => {
    const before = new ItemIndex(rows(Array.from({ length: 1000 }, (_, at) => `k${at}`)), keyOf, undefined, false);
    assert.equal(before.indexOf('k900'), 900);
    let reads = 0;
    const counting = (row: { key: string | number }) => {
      reads++;
      return row.key;
    };
    // Five rows open above it.
    const keys = Array.from({ length: 1005 }, (_, at) =>
      at >= 10 && at < 15 ? `new${at}` : `k${at < 10 ? at : at - 5}`,
    );
    const after = new ItemIndex(rows(keys), counting, undefined, false, before);
    assert.equal(after.indexOf('k900'), 905);
    assert.ok(reads < 20, `read ${reads} keys`);
  });

  test('the first enabled row at or after an index, or the last one', () => {
    const items = rows(['a', 'b', 'c', 'd']);
    nth(items, 2).off = true;
    const index = new ItemIndex(items, keyOf, offOf, false);
    assert.equal(index.enabledFrom(2), 3);
    assert.equal(index.enabledFrom(0), 0);
    assert.equal(index.enabledFrom(9), 3);
    assert.equal(new ItemIndex(rows([]), keyOf, offOf, false).enabledFrom(0), undefined);
  });
});

test('validated indexes check all keys, even disabled rows, and cache misses', () => {
  assert.throws(() => new ItemIndex(rows([1, 1]), keyOf, offOf, true, undefined, true), /Duplicate/);
  let reads = 0;
  const index = new ItemIndex(
    rows([1, '1']),
    (item) => {
      reads++;
      return item.key;
    },
    offOf,
    false,
    undefined,
    true,
  );
  assert.equal(index.indexOf('missing'), undefined);
  assert.equal(index.track(1), '1');
  assert.equal(reads, 2);
});
