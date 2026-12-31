// The standalone examples and CLI templates resolve `ludic-canvas` from their own node_modules,
// which a repository checkout does not install. Without it every import has an
// error type, and type-aware lint reports each use as unsafe. Link the built
// package where those projects look for it. The link is ignored by Git.
//
//   npm run build && node tools/types/examples.mjs
import { existsSync, mkdirSync, realpathSync, statSync, symlinkSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
if (!existsSync(join(root, 'dist/index.d.ts'))) throw new Error('Run npm run build first: dist/index.d.ts is missing');

/** @param {string} path @param {string} source */
function link(path, source) {
  const target = relative(dirname(path), source);
  mkdirSync(dirname(path), { recursive: true });
  try {
    symlinkSync(target, path, statSync(source).isDirectory() ? 'junction' : 'file');
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
    if (realpathSync(path) !== realpathSync(source))
      throw new Error(`${path} exists but does not link to ${source}`, { cause: error });
  }
}

for (const consumer of ['examples', 'cli/templates']) link(join(root, consumer, 'node_modules/ludic-canvas'), root);
// `ludic-canvas init` adds the chosen template's world next to the shared files.
link(join(root, 'cli/templates/shared/src/world.ts'), join(root, 'cli/templates/canvas2d/world.ts'));
