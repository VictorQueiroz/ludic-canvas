export const NATIVE_SCROLL_BUDGET = 16 * 1024 * 1024;

export interface NativeTilePlan {
  indices: number[];
  start: number;
  end: number;
  tileHeight: number;
  bytes: number;
}

/** What the tiles of a region take that cover its viewport at any offset. */
export function coverageBytes(width: number, viewport: number, content: number, dpr: number, tileHeight: number) {
  const tiles = Math.min(Math.ceil(content / tileHeight), Math.ceil(viewport / tileHeight) + 1);
  return tiles * Math.ceil(width * dpr) * Math.ceil(tileHeight * dpr) * 4;
}

/** What the first of several regions may spend of a budget: what it needs, and its share of what is left once
 * the others that fit have what they need. */
export function shareOf(budget: number, needs: readonly number[]) {
  const [first = 0] = needs;
  if (first > budget) return budget;
  let spare = budget;
  let fitting = 0;
  for (const need of needs)
    if (need <= spare) {
      spare -= need;
      fitting++;
    }
  return first + spare / fitting;
}

/** Pure planning: full visible coverage plus bounded compositor overscan. That is one tile on either side, or
 * with a `heading` the whole budget, most of it where the region is going. */
export function planNativeTiles(
  width: number,
  viewport: number,
  content: number,
  offset: number,
  dpr: number,
  tileHeight: number,
  budget: number,
  heading?: -1 | 0 | 1,
): NativeTilePlan | undefined {
  if (
    ![width, viewport, content, offset, dpr, tileHeight, budget].every(Number.isFinite) ||
    width <= 0 ||
    viewport <= 0 ||
    content <= viewport ||
    dpr <= 0 ||
    tileHeight < 1 ||
    budget <= 0
  )
    return;
  const at = Math.max(0, Math.min(offset, content - viewport));
  const bytes = Math.ceil(width * dpr) * Math.ceil(tileHeight * dpr) * 4;
  const capacity = Math.floor(budget / bytes);
  const count = Math.ceil(content / tileHeight);
  let first = Math.floor(at / tileHeight);
  let last = Math.min(count - 1, Math.ceil((at + viewport) / tileHeight) - 1);
  // With a heading, whether the region fits does not depend on where it is: it must not stop in the middle.
  const needed = heading === undefined ? last - first + 2 : Math.ceil(viewport / tileHeight) + 1;
  if (capacity < Math.min(count, needed)) return;
  if (heading === undefined) {
    if (first > 0 && last - first + 1 < capacity) first--;
    if (last < count - 1 && last - first + 1 < capacity) last++;
  } else {
    const spare = Math.min(capacity, count) - (last - first + 1);
    const less = Math.min(spare, Math.max(1, Math.floor(spare / 4)));
    const wanted = heading ? (heading > 0 ? less : spare - less) : Math.floor(spare / 2);
    // What one side has no room for goes to the other.
    const before = Math.min(first, Math.max(wanted, spare - (count - 1 - last)));
    first -= before;
    last += spare - before;
  }
  return {
    indices: Array.from({ length: last - first + 1 }, (_, i) => first + i),
    start: first * tileHeight,
    end: Math.min(content, (last + 1) * tileHeight),
    tileHeight,
    bytes: (last - first + 1) * bytes,
  };
}
