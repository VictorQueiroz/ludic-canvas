import assert from 'node:assert/strict';
import { test } from 'vitest';
import { cacheInventory } from '../src/runtime/react-cache.ts';

test('cache inventory separates alternate slots and counts shared arrays once without reading values', () => {
  function Row() {}
  const secret = {
    get label(): string {
      throw new Error('never read a property');
    },
  };
  const shared = [secret, 'secret', () => {}, Symbol.for('react.memo_cache_sentinel')];
  const alternate = { type: Row, updateQueue: { memoCache: { data: [shared, [null, [], 1]] } } };
  const row = { type: Row, alternate, updateQueue: { memoCache: { data: [shared] } } };
  const root = { current: { child: row, alternate: { child: alternate } } };
  assert.deepEqual(cacheInventory(root), [
    { owner: 'Row', tree: 'current', arrays: 1, slots: 4, empty: 1, objects: 1, lists: 0, functions: 1, primitives: 1 },
    {
      owner: 'Row',
      tree: 'alternate',
      arrays: 1,
      slots: 3,
      empty: 0,
      objects: 0,
      lists: 1,
      functions: 0,
      primitives: 2,
    },
  ]);
  assert.equal(shared[0], secret);
});

test('a shared child takes precedence over its alternate and siblings are included', () => {
  function Row() {}
  const leaf = { type: Row, updateQueue: { memoCache: { data: [[false]] } } };
  const root = { current: { child: { sibling: leaf }, alternate: { child: leaf } } };
  assert.deepEqual(
    cacheInventory(root).map((r) => [r.tree, r.slots]),
    [['current', 1]],
  );
  assert.deepEqual(cacheInventory({ current: {} }), []);
  assert.throws(() => cacheInventory({}), /root/);
});
