import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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

  it('links only to pages and anchors that exist', () => {
    const anchors = new Map([...pages].map(([path, html]) => [path, new Set(all(html, /\sid="([^"]+)"/g))]));
    const files = renderFiles();
    const broken: string[] = [];
    let checked = 0;
    for (const [path, html] of pages)
      for (const href of all(html, /<a [^>]*?href="([^"]+)"/g).map(decode)) {
        const url = new URL(href, `https://site.test/${path}`);
        if (url.host !== 'site.test') continue;
        const target = url.pathname.slice(1);
        // Measurements and other files are served as they are, outside the rendered pages.
        if (!anchors.has(target) && (files.has(target) || existsSync(join('docs/public', target)))) continue;
        checked++;
        if (!anchors.has(target) || (url.hash && !anchors.get(target)?.has(decodeURIComponent(url.hash.slice(1)))))
          broken.push(`/${path} → ${href}`);
      }
    expect(broken).toEqual([]);
    expect(checked).toBeGreaterThan(100);
  });

  it('imports only what the package exports in its examples', async () => {
    const entries: Record<string, object> = {
      'ludic-canvas': await import('../src/index.ts'),
      'ludic-canvas/core': await import('../src/core.ts'),
      'ludic-canvas/engine': await import('../src/engine.ts'),
      'ludic-canvas/motion': await import('../src/motion/index.ts'),
      'ludic-canvas/native': await import('../src/native.ts'),
      'ludic-canvas/shaping': await import('../src/shaping.ts'),
    };
    const types = new Set(readReference().map(({ name }) => name));
    const code = [...pages.values()].flatMap((html) =>
      all(html, /<code(>[\s\S]*?<)\/code>/g).map((block) => decode(all(block, />([^<]*)</g).join(''))),
    );
    const unknown: string[] = [];
    let checked = 0;
    for (const source of code)
      for (const [, names, module] of source.matchAll(/import\s*\{([^}]*)\}\s*from '(ludic-canvas[^'?]*)'/g))
        for (const entry of (names ?? '').split(',').map((name) => name.trim())) {
          if (!entry) continue;
          const name = nth(entry.replace(/^type /, '').split(' as '), 0);
          checked++;
          if (!(name in (entries[module ?? ''] ?? {})) && !types.has(name)) unknown.push(`${name} from ${module}`);
        }
    expect(unknown).toEqual([]);
    expect(checked).toBeGreaterThan(20);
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
