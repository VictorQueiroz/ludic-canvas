// Shared output step for the type generators: write formatted source, or with
// --check fail when the checked-in file no longer matches its source of truth.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { format, resolveConfig } from 'prettier';

export const root = resolve(import.meta.dirname, '../..');

/**
 * @param {string} path Repository-relative output.
 * @param {string} source
 * @param {string} command Command that regenerates the output.
 */
export async function writeGenerated(path, source, command) {
  const file = resolve(root, path);
  const text = await format(source, { ...(await resolveConfig(file)), filepath: file });
  const current = await readFile(file, 'utf8').catch(() => undefined);
  if (process.argv.includes('--check')) {
    // Git may check the file out with CRLF on Windows.
    if (current?.replaceAll('\r\n', '\n') !== text) throw new Error(`${path} is stale; run ${command}`);
    console.log(`${path} is current`);
  } else {
    if (current !== text) await writeFile(file, text);
    console.log(`Generated ${path}`);
  }
}
