import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { Document, origin } from './document.tsx';
import { routes } from './routes.tsx';

/** Every page's HTML by path. */
export const renderPages = () =>
  new Map(routes.map((route) => [route.path, `<!doctype html>${renderToStaticMarkup(<Document route={route} />)}\n`]));

const listed = routes.filter((route) => !route.unlisted);
const link = (title: string, path: string) => `- [${title}](${origin}/${path})`;

/** Files for crawlers and editors that follow from the pages or the package. */
export const renderFiles = () =>
  new Map([
    ['font-atlas.schema.json', readFileSync('font-atlas.schema.json', 'utf8')],
    ['robots.txt', `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`],
    [
      'sitemap.xml',
      `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${listed
        .map(({ path }) => `<url><loc>${origin}/${path}</loc></url>`)
        .join('')}</urlset>\n`,
    ],
    [
      'llms.txt',
      `# Ludic Canvas

React UI for browser games, using Yoga WASM and WebGL 1, WebGL 2 or WebGPU.

${[
  link('Guide', 'guide/'),
  link('Components', 'components/'),
  link('API', 'api/'),
  link('Performance', 'performance/'),
  link('Playable example', 'play/'),
].join('\n')}
- [Source](https://github.com/VictorQueiroz/ludic-canvas)
`,
    ],
  ]);
