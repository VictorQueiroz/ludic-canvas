import { present } from '../../src/present.ts';

/** The item at `index`, failing on a missing record instead of comparing `undefined`. */
export function nth<T>(items: ArrayLike<T>, index: number): NonNullable<T> {
  return present(items[index], `item ${index} of ${items.length}`);
}

export function last<T>(items: ArrayLike<T>): NonNullable<T> {
  return nth(items, items.length - 1);
}

type Tuple<T, N extends number, R extends T[] = []> = R['length'] extends N ? R : Tuple<T, N, [...R, T]>;
const hasLength = <T, N extends number>(items: T[], count: N): items is T[] & Tuple<T, N> => items.length === count;

/** Destructure a list whose complete length is part of the expectation. */
export function exactly<T, const N extends number>(items: T[], count: N): Tuple<T, N> {
  if (!hasLength(items, count)) throw new Error(`Expected ${count} items, received ${items.length}`);
  return items;
}

type With<T, K extends keyof T> = T & { [P in K]-?: NonNullable<T[P]> };
const supports = <T extends object, K extends keyof T>(value: T, keys: readonly K[]): value is With<T, K> =>
  keys.every((key) => value[key] !== undefined && value[key] !== null);

/** Narrow members that exist only when a renderer or root negotiated them. */
export function capable<T extends object, K extends keyof T>(value: T, ...keys: K[]): With<T, K> {
  if (!supports(value, keys)) throw new Error(`Missing one of: ${keys.join(', ')}`);
  return value;
}

/**
 * A stand-in for a host interface too large to implement. The compiler checks every supplied
 * member, and reading one that was not supplied throws, so a double cannot pass silently for a
 * complete object. Supply `undefined` for a member the code under test may look for and not find.
 */
export function fake<T extends object>(name: string, members: Partial<T>): T {
  const proxy = new Proxy(members, {
    get(target, key) {
      if (typeof key === 'string' && !(key in target)) throw new Error(`Unexpected ${name}.${key}`);
      const value: unknown = Reflect.get(target, key);
      return value;
    },
  });
  return proxy as T;
}
