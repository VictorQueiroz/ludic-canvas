import { build } from 'vite';

export async function buildPage() {
  const result = await build({
    configFile: false,
    root: import.meta.dirname,
    base: './',
    worker: {
      format: 'es',
      // The package declares no side effects, so a bare import of the real worker would be dropped.
      plugins: () => [
        {
          name: 'keep-motion-worker',
          transform: (code, id) =>
            id.endsWith('/src/browser/motion-worker.ts') ? { code, moduleSideEffects: true } : undefined,
        },
      ],
    },
    plugins: [
      {
        name: 'instrument-motion-worker',
        enforce: 'pre',
        transform(code, id) {
          if (id.endsWith('/src/browser/motion-compositor.ts'))
            return code.replace('./motion-worker.js', '../../tests/benchmarks/presentation/worker.ts');
        },
      },
    ],
    build: { write: false, target: 'es2023', assetsInlineLimit: 0 },
  });
  if (!('output' in result)) throw new Error('Expected a single page build');
  return new Map(result.output.map((file) => [file.fileName, file.type === 'chunk' ? file.code : file.source]));
}
