#!/usr/bin/env node
// Checks that links inside the built documentation and the repository's Markdown lead somewhere.
// Links to other sites are not requested: their outages are not this repository's failures.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const problems: string[] = [];
let checked = 0;

const pages = readdirSync('site', { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => file.endsWith('.html'));
const attribute = (html: string, name: string) =>
  [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, 'g'))].flatMap(
    ([, value]) => value?.replaceAll('&amp;', '&') ?? [],
  );
const contents = new Map(pages.map((page) => [page, readFileSync(join('site', page), 'utf8')]));
const anchors = new Map([...contents].map(([page, html]) => [page, new Set(attribute(html, 'id'))]));

for (const [page, html] of contents)
  for (const link of [...attribute(html, 'href'), ...attribute(html, 'src')]) {
    if (/^(data|mailto|blob):/.test(link)) continue;
    const url = new URL(link, `https://site.invalid/${page}`);
    if (url.host !== 'site.invalid') continue;
    checked++;
    const path = decodeURIComponent(url.pathname).slice(1);
    const target = [path, join(path, 'index.html').replaceAll('\\', '/')].find(
      (file) => existsSync(join('site', file)) && statSync(join('site', file)).isFile(),
    );
    const fragment = decodeURIComponent(url.hash.slice(1));
    if (!target) problems.push(`site/${page}: ${link} does not exist`);
    else if (fragment && anchors.get(target)?.has(fragment) === false)
      problems.push(`site/${page}: ${link} has no such section`);
  }

const documents = execFileSync('git', ['ls-files', '-z', '--', '*.md'], { encoding: 'utf8' }).split('\0');
for (const document of documents.filter(Boolean)) {
  const prose = readFileSync(document, 'utf8').replaceAll(/```[^]*?```|`[^`\n]*`/g, '');
  for (const [, link] of prose.matchAll(/\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
    if (!link || /^([a-z]+:|#|\/)/i.test(link)) continue;
    checked++;
    const [path = ''] = link.split('#');
    if (!existsSync(join(dirname(document), decodeURIComponent(path))))
      problems.push(`${document}: ${link} does not exist`);
  }
}

if (!pages.length || !checked) problems.push('No links found; build the documentation first');
for (const problem of problems) console.error(`✗ ${problem}`);
if (problems.length) process.exitCode = 1;
else console.log(`Verified: ${checked} internal links in ${pages.length} pages and ${documents.length - 1} documents`);
