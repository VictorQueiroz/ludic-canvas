import type { Area, Route } from './routes.tsx';
import { version } from './version.ts';

export const origin = 'https://libraries.ludic-canvas.victorqueiroz.dev';
const description =
  'Build React interfaces for browser games with Yoga WebAssembly layout and WebGL rendering. Guides, interactive examples and a generated TypeScript API reference.';
const areas: [area: Area, href: string, title: string][] = [
  ['home', '/', 'Overview'],
  ['guide', '/guide/', 'Guide'],
  ['components', '/components/', 'Components'],
  ['api', '/api/', 'API reference'],
  ['play', '/play/', 'Play'],
  ['performance', '/performance/', 'Performance'],
];

function Header({ area }: { area: Area | undefined }) {
  return (
    <header>
      <a className="brand" href="/">
        <span className="mark">lc</span> Ludic Canvas<span className="version">{version}</span>
      </a>
      <nav aria-label="Main navigation">
        {areas.map(([name, href, title]) => (
          <a key={name} aria-current={name === area ? 'page' : undefined} href={href}>
            {title}
          </a>
        ))}
        <a href="https://github.com/VictorQueiroz/ludic-canvas">
          GitHub <span aria-hidden="true">↗</span>
        </a>
      </nav>
    </header>
  );
}

function Contents({ title, links }: NonNullable<Route['contents']>) {
  return (
    <aside aria-label="On this page">
      <details className="page-toc" open>
        <summary>On this page</summary>
        <div>
          <span className="aside-title">{title}</span>
          {links.map((link) => (
            <a key={link.id} href={`#${link.id}`}>
              {link.title}
            </a>
          ))}
        </div>
      </details>
    </aside>
  );
}

/** A whole page. Vite bundles the styles and scripts it names. */
export function Document({ route }: { route: Route }) {
  const { path, title, content, area, main = 'document', styles = [], script, game, contents } = route;
  const body = (
    <main id="main" className={main}>
      {content}
    </main>
  );
  return (
    <html lang="en" className="painting">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <title>{`${title} · Ludic Canvas`}</title>
        <meta name="description" content={description} />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="canonical" href={`${origin}/${path}`} />
        {['/style.css', '/canvas/surface.css', ...styles].map((href) => (
          <link key={href} rel="stylesheet" href={href} />
        ))}
      </head>
      <body className={game ? 'game-page' : undefined}>
        <a className="skip" href="#main">
          Skip to content
        </a>
        <Header area={area} />
        {contents ? (
          <div className="document-layout">
            <Contents {...contents} />
            {body}
          </div>
        ) : (
          body
        )}
        <footer>
          <span>
            Made by <a href="https://github.com/VictorQueiroz">Victor Queiroz</a>
          </span>
          <span>MIT licensed · React 19 · WebGL 1 · Yoga WASM</span>
        </footer>
        <script type="module" src="/enhance.ts" />
        {script && <script type="module" src={script} />}
      </body>
    </html>
  );
}
