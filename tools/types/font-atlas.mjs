// Derives the font CLI's configuration types from the published JSON schema.
// Usage: node tools/types/font-atlas.mjs [--check]
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { array, expectShape, get, isObject, parseJson, string } from '../lib/json.ts';
import { root, writeGenerated } from '../lib/generated.mjs';

const source = 'font-atlas.schema.json';
const command = 'node tools/types/font-atlas.mjs';

/** @type {string[]} */
const declarations = [];

/** @param {unknown} schema */
function documentation(schema) {
  const lines = [];
  const description = get(schema, 'description');
  if (typeof description === 'string') lines.push(description);
  const fallback = get(schema, 'default');
  if (fallback !== undefined) lines.push(`@default ${JSON.stringify(fallback)}`);
  if (lines.some((line) => line.includes('*/'))) throw new Error('Schema text would close the generated comment');
  return lines.length ? `/**\n${lines.map((line) => ` * ${line}\n`).join('')} */\n` : '';
}

/**
 * Emit an interface for an object with named properties, or return an inline type.
 * @param {unknown} schema
 * @param {string} name Interface name, if this schema needs one.
 * @returns {string}
 */
function type(schema, name) {
  const kind = get(schema, 'type');
  if (kind === 'string' || kind === 'number' || kind === 'boolean') return kind;
  if (kind === 'array') return `${type(get(schema, 'items'), name.replace(/s$/, ''))}[]`;
  if (kind !== 'object') throw new Error(`Unsupported schema type for ${name}: ${JSON.stringify(kind)}`);
  const properties = get(schema, 'properties');
  if (!isObject(properties)) return `Record<string, ${type(get(schema, 'additionalProperties'), name)}>`;
  if (get(schema, 'additionalProperties') !== false) throw new Error(`${name} must reject additional properties`);
  const required = expectShape(get(schema, 'required') ?? [], array(string), `required list for ${name}`);
  const members = Object.entries(properties).map(([key, value]) => {
    const child = type(value, `FontAtlas${key.charAt(0).toUpperCase()}${key.slice(1)}`);
    return `${documentation(value)}${JSON.stringify(key)}${required.includes(key) ? '' : '?'}: ${child};`;
  });
  declarations.push(`export interface ${name} {\n${members.join('\n')}\n}`);
  return name;
}

type(parseJson(await readFile(resolve(root, source), 'utf8')), 'FontAtlasConfig');
await writeGenerated(
  'cli/font-atlas-config.d.ts',
  `// Generated from ${source} by ${command}. Do not edit.\n\n${declarations.join('\n\n')}\n`,
  command,
);
