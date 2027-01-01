import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Code } from '../docs/app/code.tsx';
import { languages, type Language } from '../docs/app/highlight.ts';
import { pagePaths } from '../docs/app/plugin.ts';
import { readReference } from '../docs/app/reference.ts';
import { renderFiles, renderPages } from '../docs/app/render.tsx';
import { routes } from '../docs/app/routes.tsx';
import { version } from '../docs/app/version.ts';
import { nth } from './support/narrow.ts';

/** The first capture group of a required match. */
const capture = (text: string, pattern: RegExp) => nth(pattern.exec(text) ?? [], 1);
const all = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((match) => nth(match, 1));
const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'" };
const decode = (html: string) => html.replace(/&(#x27|amp|lt|gt|quot);/g, (_, name: string) => named[name] ?? '');
const render = (node: ReactNode) => renderToStaticMarkup(node);

describe('documentation code', () => {
  it('highlights syntax at build time and preserves copyable code exactly', () => {
    const source = 'const label = "<canvas> & coins &lt; &#x3C;";\n\n// café\nconsole.log(label);';
    const html = render(
      <Code lang="typescript" title="src/main.ts">
        {source}
      </Code>,
    );
    expect(html).toMatch(/style="color:#[A-Fa-f0-9]+"/);
    expect(html).toContain('tabindex="0"');
    expect(decode(all(capture(html, /<code(>[\s\S]*?<)\/code>/), />([^<]*)</g).join(''))).toBe(source);
    expect(html).toContain('Copy src/main.ts code');
    expect(html).not.toContain('<script');
  });

  it.each(Object.keys(languages) as Language[])('labels %s and gives each example its own control target', (lang) => {
    const html = render(
      <>
        <Code lang={lang}>sample</Code>
        <Code lang={lang}>sample</Code>
      </>,
    );
    expect(html).toContain(`data-language="${lang}"`);
    expect(html).toContain('data-copy-code');
    const targets = all(html, /aria-controls="([^"]+)"/g);
    expect(new Set(targets).size).toBe(2);
    for (const target of targets) {
      expect(html).toContain(`<pre id="${target}" aria-labelledby="${target}-caption"`);
      expect(html).toContain(`<span id="${target}-caption"`);
    }
  });
});

describe('documentation pages', () => {
  const pages = renderPages();

  it('serves every route', () => {
    expect([...pages.keys()].sort()).toEqual([...pagePaths].sort());
  });

  it.each([...pages])('describes /%s and keeps its anchors unique', (path, html) => {
    expect(html).toMatch(/^<!doctype html><html lang="en"/);
    expect(html).toContain(`<link rel="canonical" href="https://libraries.ludic-canvas.victorqueiroz.dev/${path}"/>`);
    expect(all(html, /(<h1)[ >]/g)).toHaveLength(1);
    expect(html).toContain(`<span class="version">${version}</span>`);
    const ids = all(html, /\sid="([^"]+)"/g);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it('lists the sections of a page beside it', () => {
    for (const { path, contents } of routes) {
      if (!contents) continue;
      const html = pages.get(path) ?? '';
      for (const { id } of contents.links) {
        expect(html, id).toContain(`<a href="#${id}">`);
        expect(html, id).toContain(`<section id="${id}"`);
      }
    }
  });

  it('publishes the schema as packaged and maps the listed pages', () => {
    const files = renderFiles();
    expect(files.get('font-atlas.schema.json')).toBe(readFileSync('font-atlas.schema.json', 'utf8'));
    const listed = routes.filter((route) => !route.unlisted);
    expect(all(files.get('sitemap.xml') ?? '', /<loc>https:\/\/[^/]+\/([^<]*)<\/loc>/g)).toEqual(
      listed.map(({ path }) => path),
    );
  });
});

describe('API reference', () => {
  const entries = new Map(readReference().map((entry) => [entry.name, entry]));

  it('documents the inherited focus contract at the portable entry point', () => {
    for (const [name, member] of [
      ['PortableFocus', 'cancelFocus'],
      ['FocusTarget', 'restore'],
      ['PortableUIRoot', 'PortableFocus'],
    ] as const) {
      expect(entries.get(name)?.core, name).toBe(true);
      expect(entries.get(name)?.declaration).toContain(member);
    }
    expect(entries.get('createUI')?.core).toBe(false);
  });

  it('anchors each declaration by its symbol', () => {
    const api = renderPages().get('api/') ?? '';
    for (const name of entries.keys()) expect(api, name).toContain(`aria-controls="code-api-${name}"`);
  });
});
