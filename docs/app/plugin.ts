import { resolve } from 'node:path';
import { normalizePath, runnerImport, type Plugin, type ViteDevServer } from 'vite';

type Renderer = typeof import('./render.tsx');

const root = resolve(import.meta.dirname, '..');
const types: Record<string, string> = { json: 'application/json', txt: 'text/plain', xml: 'application/xml' };

// Vite needs these before any page can be rendered. `routes.tsx` describes each of them.
export const pagePaths = [
  '',
  'guide/',
  'components/',
  'api/',
  'performance/',
  'native-scroll/',
  'play/',
  'play/orbital-relay/',
  '3d/',
  'input/',
  'selection/',
];

/**
 * Builds and serves the documentation from its React pages. There is no HTML to keep: each page is
 * rendered when Vite asks for it.
 */
export function docsPages(): Plugin {
  const pages = new Map(pagePaths.map((path) => [normalizePath(resolve(root, path, 'index.html')), path]));
  let rendered: Map<string, string> | undefined;

  const serve = (server: ViteDevServer) => {
    const load = () => server.ssrLoadModule('/app/render.tsx') as Promise<Renderer>;
    const answer = async (path: string): Promise<[type: string, body: string] | undefined> => {
      if (pagePaths.includes(path)) {
        const html = (await load()).renderPages().get(path);
        return html === undefined ? undefined : ['text/html', await server.transformIndexHtml(`/${path}`, html)];
      }
      if (!/^[\w.-]+\.(json|txt|xml)$/.test(path)) return;
      const file = (await load()).renderFiles().get(path);
      return file === undefined ? undefined : [types[path.split('.').pop() ?? ''] ?? 'text/plain', file];
    };
    server.middlewares.use((request, response, next) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname.slice(1).replace(/index\.html$/, '');
      answer(path)
        .then((found) => {
          if (!found) return next();
          response.setHeader('Content-Type', `${found[0]}; charset=utf-8`);
          response.end(found[1]);
        })
        .catch(next);
    });
  };

  return {
    name: 'ludic-docs-pages',
    enforce: 'pre',
    config: () => ({ appType: 'mpa', build: { rolldownOptions: { input: [...pages.keys()] } } }),
    configureServer: serve,
    handleHotUpdate({ file, server }) {
      // Pages run only on the server, so a change to one reloads the browser.
      if (file.startsWith(normalizePath(resolve(root, 'app')))) server.ws.send({ type: 'full-reload' });
    },
    resolveId(id) {
      return pages.has(normalizePath(id)) ? normalizePath(id) : undefined;
    },
    async load(id) {
      const path = pages.get(id);
      if (path === undefined) return;
      if (!rendered) {
        const { module } = await runnerImport<Renderer>(resolve(root, 'app/render.tsx'), { configFile: false });
        rendered = module.renderPages();
        for (const [fileName, source] of module.renderFiles()) this.emitFile({ type: 'asset', fileName, source });
      }
      const html = rendered.get(path);
      if (html === undefined) this.error(`No page is rendered at /${path}`);
      return html;
    },
  };
}
