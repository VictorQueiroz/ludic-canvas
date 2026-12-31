import { readFileSync } from 'node:fs';
import { validateFontMetrics, type AtlasJson } from '../../src/gfx/font.ts';
import { isArray, isObject, number, type Guard } from '../../tools/lib/json.ts';

// Guards the shared set in tools/lib/json.ts does not need.
export const nothing: Guard<null> = (value) => value === null;
export const either =
  <T>(...guards: Guard<T>[]): Guard<T> =>
  (value): value is T =>
    guards.some((guard) => guard(value));
export const four: Guard<[number, number, number, number]> = (value): value is [number, number, number, number] =>
  isArray(value) && value.length === 4 && value.every(number);

/** Check a declared type. Unlike an inferred `object`, omitting any of its fields, optional ones included, is an error. */
export function shape<T extends object>(fields: { [K in keyof T]-?: Guard<T[K]> }): Guard<T> {
  const guards = Object.entries<Guard<unknown>>(fields);
  return (value): value is T => isObject(value) && guards.every(([key, guard]) => guard(value[key]));
}

/** The bundled atlas metrics, through the same validation as a loaded font. */
export function defaultMetrics(): AtlasJson {
  return validateFontMetrics(
    JSON.parse(readFileSync(new URL('../../assets/default-font.json', import.meta.url), 'utf8')),
  );
}
