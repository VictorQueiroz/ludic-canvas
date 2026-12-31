import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCodeRenderer } from '../tools/docs-code.mjs';
import { nth } from './support/narrow.ts';

/** @import { CodeRenderer } from '../tools/docs-code.mjs' */

/**
 * The first capture group of a required match.
 * @param {string} text
 * @param {RegExp} pattern
 */
const capture = (text, pattern) => nth(pattern.exec(text) ?? [], 1);

/** @type {CodeRenderer} */
let renderer;
beforeAll(async () => {
  renderer = await createCodeRenderer();
});
afterAll(() => renderer.dispose());

describe('documentation code blocks', () => {
  it('highlights syntax at build time and preserves copyable code exactly', () => {
    const source = 'const label = "<canvas> & coins &lt; &#x3C;";\n\n// café\nconsole.log(label);';
    const html = renderer.code(source, 'typescript', 'src/main.ts');
    expect(html).toContain('class="shiki');
    expect(html).toMatch(/style="color:#[A-Fa-f0-9]+"/);
    expect(html).toContain('tabindex="0"');
    /** @type {Record<string, string>} */
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    const text = capture(html, /<code>([\s\S]*?)<\/code>/)
      .replace(/<[^>]+>/g, '')
      .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (/** @type {string} */ _, /** @type {string} */ entity) => {
        if (entity.startsWith('#'))
          return String.fromCodePoint(
            entity.charAt(1).toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1)),
          );
        return named[entity] ?? '';
      });
    expect(text).toBe(source);
    expect(html).toContain('Copy src/main.ts code');
    expect(html).not.toContain('<script');
  });

  it.each(['tsx', 'typescript', 'json', 'html', 'bash'])(
    'labels %s and gives each block its own control target',
    (lang) => {
      const first = renderer.code('sample', lang);
      const second = renderer.code('sample', lang);
      expect(first).toContain(`data-language="${lang}"`);
      const controls = /aria-controls="([^"]+)"/;
      expect(capture(first, controls)).not.toBe(capture(second, controls));
      expect(first).toContain('data-copy-code');
    },
  );

  it('rejects unspecified grammars instead of silently mislabeling code', () => {
    expect(() => renderer.code('sample', 'not-a-language')).toThrow('Unsupported documentation language');
  });
});

it('keeps copy and caption targets stable when unrelated examples are inserted', async () => {
  const other = await createCodeRenderer();
  try {
    const source = 'const root = createUI(options);';
    const original = renderer.code(source, 'typescript', 'Mount');
    other.code('npm install ludic-canvas', 'bash');
    const shifted = other.code(source, 'typescript', 'Mount');
    const target = capture(original, /aria-controls="([^"]+)"/);
    expect(shifted).toContain('aria-controls="' + target + '"');
    expect(shifted).toContain('id="' + target + '-caption"');
    expect(shifted).toContain('aria-labelledby="' + target + '-caption"');
    expect(other.code(source, 'typescript', 'Mount')).not.toContain('id="' + target + '"');
  } finally {
    other.dispose();
  }
});

it('documents the inherited focus contract at the portable entry point', () => {
  const api = readFileSync(new URL('../docs/api/index.html', import.meta.url), 'utf8');
  for (const [name, member] of [
    ['PortableFocus', 'cancelFocus'],
    ['FocusTarget', 'restore'],
    ['PortableUIRoot', 'PortableFocus'],
  ]) {
    const entry = api.split(`<section id="${name}"`)[1]?.split('</section>')[0];
    expect(entry).toContain('ludic-canvas/core');
    expect(entry).toContain(member);
  }
});

it('keeps generated reference links and declarations on independent lines', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../docs/api/index.html', import.meta.url), 'utf8');
  const entries = [...html.matchAll(/<section id="([^"]+)" class="api-entry">/g)].map(([, name]) => name);
  expect(entries.length).toBeGreaterThan(0);
  expect(new Set(entries).size).toBe(entries.length);
  const lines = new Set(html.split('\n'));
  const targets = new Set([...html.matchAll(/aria-controls="(code-api-[^"]+)"/g)].map(([, id]) => id));
  for (const name of entries) {
    expect(lines.has(`<a href="#${name}">${name}</a>`), name).toBe(true);
    expect(lines.has(`<section id="${name}" class="api-entry">`), name).toBe(true);
    expect(targets.has(`code-api-${name}`), name).toBe(true);
  }
});

it('keeps API code targets stable as a symbol gains new properties', async () => {
  const revised = await createCodeRenderer();
  try {
    const source = 'interface UIRoot { frame(): void }';
    const original = renderer.apiCode(source, 'UIRoot');
    const updated = revised.apiCode('interface UIRoot { frame(): void; stop(): void }', 'UIRoot');
    for (const html of [original, updated]) {
      expect(html).toContain('id="code-api-UIRoot"');
      expect(html).toContain('aria-controls="code-api-UIRoot"');
      expect(html).toContain('id="code-api-UIRoot-caption"');
      expect(html).toContain('aria-labelledby="code-api-UIRoot-caption"');
    }
    expect(renderer.code(source, 'typescript', 'UIRoot')).not.toContain('code-api-UIRoot');
    expect(() => renderer.apiCode(source, 'UIRoot')).toThrow(/duplicate/i);
    expect(() => renderer.apiCode(source, 'bad"name')).toThrow(/invalid/i);
  } finally {
    revised.dispose();
  }
});
