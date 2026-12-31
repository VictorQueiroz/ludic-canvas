function holds<T>(items: readonly T[], index: number, _item: T | undefined): _item is T {
  return Number.isInteger(index) && index >= 0 && index < items.length;
}

/** The item of an existing row. An application may store undefined there, so only the index is checked. */
export function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (!holds(items, index, item)) throw new RangeError(`No virtual item at index ${index}`);
  return item;
}
