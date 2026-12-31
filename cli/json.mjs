// Parsed JSON and caught errors stay `unknown` until a check narrows them.
// The published CLI must stay self-contained; repository tools build on this file.

/** @typedef {{ readonly [key: string]: unknown }} JsonObject */

/**
 * @param {string} text
 * @returns {unknown}
 */
export function parseJson(text) {
  return JSON.parse(text);
}

/**
 * @param {unknown} value
 * @returns {value is JsonObject}
 */
export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * `Array.isArray` narrows `unknown` to `any[]`; this keeps the elements unknown.
 * @param {unknown} value
 * @returns {value is readonly unknown[]}
 */
export const isArray = (value) => Array.isArray(value);

/**
 * Read a nested property. Missing or non-object ancestors yield undefined.
 * @param {unknown} value
 * @param {...string} path
 * @returns {unknown}
 */
export function get(value, ...path) {
  let current = value;
  for (const key of path) current = isObject(current) ? current[key] : undefined;
  return current;
}

/**
 * @param {unknown} error
 * @returns {string}
 */
export function errorMessage(error) {
  const message = get(error, 'message');
  return typeof message === 'string' ? message : String(error);
}

/**
 * The `code` of a Node system error, such as ENOENT.
 * @param {unknown} error
 * @returns {unknown}
 */
export const errorCode = (error) => get(error, 'code');
