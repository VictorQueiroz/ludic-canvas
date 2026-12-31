import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { build } from 'vite';

const root = resolve(import.meta.dirname, '../../..');
const types: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.png': 'image/png',
};

/** A production build of the page in `folder`. */
export async function buildPage(folder: string, out: string, pages = ['index.html']) {
  await build({
    configFile: false,
    root: folder,
    logLevel: 'error',
    resolve: { alias: { 'ludic-canvas/core': resolve(root, 'src/core.ts') } },
    oxc: { jsx: { runtime: 'automatic', importSource: 'react' } },
    worker: { format: 'es' },
    build: {
      outDir: out,
      emptyOutDir: true,
      target: 'es2023',
      assetsInlineLimit: 0,
      rollupOptions: { input: pages.map((page) => join(folder, page)) },
    },
  });
}

/** Isolation is per response: `/plain/` serves the same files without it. */
export async function serve(out: string) {
  const server = createServer((request, response) => {
    const path = (request.url ?? '/').replace(/^\/plain/, '').replace(/\?.*/, '');
    const file = join(out, path.endsWith('/') ? `${path}index.html` : path);
    if (!file.startsWith(out)) return response.writeHead(403).end();
    try {
      const body = readFileSync(file);
      response.writeHead(200, {
        'Content-Type': types[extname(file)] ?? 'application/octet-stream',
        ...(request.url?.startsWith('/plain')
          ? {}
          : { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }),
      });
      return response.end(body);
    } catch {
      return response.writeHead(404).end();
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  return { origin: `http://127.0.0.1:${address.port}`, close: () => server.close() };
}
