// Runtime guards for data read from files, registries and child processes.
// Types are inferred from the guard, so a shape is declared once. Guards never
// copy or strip: the checked value is the acquired one, extra properties included.
// The published CLI cannot import this file; cli/json.mjs holds the few helpers it needs.

export type JsonObject = Readonly<Record<string, unknown>>;
export type Guard<T> = (value: unknown) => value is T;
/** The type a guard proves. */
export type Checked<G> = G extends Guard<infer T> ? T : never;

export function parseJson(text: string): unknown {
  return JSON.parse(text);
}

export const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** `Array.isArray` narrows `unknown` to `any[]`; this keeps the elements unknown. */
export const isArray = (value: unknown): value is readonly unknown[] => Array.isArray(value);

/** Read a nested property. Missing or non-object ancestors yield undefined. */
export function get(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) current = isObject(current) ? current[key] : undefined;
  return current;
}

export function errorMessage(error: unknown): string {
  const message = get(error, 'message');
  return typeof message === 'string' ? message : String(error);
}

/** The `code` of a Node system error, such as ENOENT. */
export const errorCode = (error: unknown): unknown => get(error, 'code');

export const string = (value: unknown): value is string => typeof value === 'string';
export const number = (value: unknown): value is number => typeof value === 'number';
export const boolean = (value: unknown): value is boolean => typeof value === 'boolean';
/** Accepts anything, for fields the caller inspects itself. */
export const unknown = (value: unknown): value is unknown => true;

export const oneOf =
  <const T extends string>(values: readonly T[]): Guard<T> =>
  (value): value is T =>
    values.some((allowed) => allowed === value);

export const optional =
  <T>(guard: Guard<T>): Guard<T | undefined> =>
  (value): value is T | undefined =>
    value === undefined || guard(value);

export const array =
  <T>(guard: Guard<T>): Guard<T[]> =>
  (value): value is T[] =>
    isArray(value) && value.every((item) => guard(item));

export const record =
  <T>(guard: Guard<T>): Guard<Record<string, T>> =>
  (value): value is Record<string, T> =>
    isObject(value) && Object.values(value).every((item) => guard(item));

type Shape = Readonly<Record<string, Guard<unknown>>>;
type Fields<S extends Shape> = { [K in keyof S]: Checked<S[K]> };

export const object =
  <S extends Shape>(shape: S): Guard<Fields<S>> =>
  (value): value is Fields<S> =>
    isObject(value) && Object.entries(shape).every(([key, guard]) => guard(value[key]));

/** Return the value itself once the guard accepts it. */
export function expectShape<T>(value: unknown, guard: Guard<T>, what: string): T {
  if (!guard(value)) throw new Error(`Unexpected ${what}`);
  return value;
}

/** Copy a package manifest with one dependency replaced, preserving key order. */
export function withDependency(manifest: unknown, name: string, specifier: string): JsonObject {
  const checked = expectShape(manifest, object({ dependencies: record(string) }), 'package manifest');
  return { ...checked, dependencies: { ...checked.dependencies, [name]: specifier } };
}
