import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { docsPages } from './docs/app/plugin.ts';
import hosting from './vercel.json' with { type: 'json' };

let revision = process.env.VERCEL_GIT_COMMIT_SHA ?? 'unrecorded';
try {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
  revision = head + (dirty ? '-dirty' : '');
} catch {
  /* Source archives can still build with an explicit unrecorded revision. */
}

const headers = Object.fromEntries(
  hosting.headers
    .filter(({ source }) => source === '/(.*)')
    .flatMap((rule) => rule.headers.map(({ key, value }) => [key, value])),
);

export default defineConfig({
  root: 'docs',
  plugins: [docsPages()],
  define: { __LUDIC_REVISION__: JSON.stringify(revision) },
  oxc: { jsx: { runtime: 'automatic', importSource: 'react' } },
  resolve: {
    alias: { 'ludic-canvas': resolve(import.meta.dirname, 'src/index.ts') },
    // Standalone examples may have their own installation; hooks and the renderer must share React.
    dedupe: ['react'],
  },
  build: {
    outDir: '../site',
    emptyOutDir: true,
    target: 'es2023',
    assetsInlineLimit: 0,
  },
  server: { host: '127.0.0.1' },
  // Browser tests run under the deployed site's security policy.
  preview: { headers },
});
