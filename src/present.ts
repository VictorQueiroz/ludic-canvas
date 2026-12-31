/** Narrow a value the surrounding contract guarantees, failing at the broken contract instead of a later read. */
export function present<T>(value: T, what = 'value'): NonNullable<T> {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}
