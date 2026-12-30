// Diagnostic adapter for the pinned React reconciler. Never enumerate props or
// cached object properties. A slot is a reference, not an exclusive byte count.
interface Fiber {
  child?: Fiber | null;
  sibling?: Fiber | null;
  alternate?: Fiber | null;
  type?: unknown;
  updateQueue?: { memoCache?: { data: unknown[][] } | null } | null;
}

export type ReactCacheCounts = {
  owner: string;
  tree: 'current' | 'alternate';
  arrays: number;
  slots: number;
  empty: number;
  objects: number;
  lists: number;
  functions: number;
  primitives: number;
};

export function cacheInventory(root: unknown) {
  const current = (root as { current?: Fiber } | null)?.current;
  if (!current) throw new Error('Missing React fiber root');
  const counts: ReactCacheCounts[] = [];
  const seen = new Set<unknown[]>();
  const sentinel = Symbol.for('react.memo_cache_sentinel');
  // Visit the committed tree first. Bailouts can share a subtree or backing
  // array across both trees. The second pass counts only additional arrays.
  for (const tree of ['current', 'alternate'] as const) {
    const groups = new Map<string, ReactCacheCounts>();
    const pending: (Fiber | null | undefined)[] = [tree === 'current' ? current : current.alternate];
    while (pending.length) {
      const node = pending.pop();
      if (!node) continue;
      pending.push(node.sibling, node.child);
      const cache = node.updateQueue?.memoCache;
      if (!cache) continue;
      const owner = (typeof node.type === 'function' && node.type.name) || '(anonymous)';
      for (const array of cache.data) {
        if (!Array.isArray(array) || seen.has(array)) continue;
        seen.add(array);
        let group = groups.get(owner);
        if (!group) {
          group = { owner, tree, arrays: 0, slots: 0, empty: 0, objects: 0, lists: 0, functions: 0, primitives: 0 };
          groups.set(owner, group);
          counts.push(group);
        }
        group.arrays++;
        group.slots += array.length;
        for (const value of array) {
          if (value === sentinel) group.empty++;
          else if (typeof value === 'function') group.functions++;
          else if (Array.isArray(value)) group.lists++;
          else if (typeof value === 'object' && value !== null) group.objects++;
          else group.primitives++;
        }
      }
    }
  }
  return counts;
}
