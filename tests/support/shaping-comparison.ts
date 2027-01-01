import type { Page } from '@playwright/test';

// Empty same-origin document: neither path inherits a font or module from a demo.
export async function blankPage(page: Page) {
  const url = 'http://127.0.0.1:6173/text-comparison';
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Text</title>' }),
  );
  await page.goto(url);
}
export function comparison(page: Page, mode: 'atlas' | 'shaping') {
  return page.evaluateHandle(async (mode) => {
    const text = 'AV😀';
    const start = performance.now();
    async function load() {
      if (mode === 'atlas') {
        const path = '/src/gfx/font.ts';
        const { FontBook, Font, validateFontMetrics } = (await import(path)) as typeof import('../../src/gfx/font.ts');
        const metrics = validateFontMetrics(await (await fetch('/assets/default-font.json')).json());
        const fonts = new FontBook();
        fonts.add(
          new Font('ui', 0, metrics, {
            handle: {},
            width: metrics.atlas.width,
            height: metrics.atlas.height,
            bytes: 0,
          }),
        );
        return (size: number) => {
          const style = { font: 'ui', size };
          const intrinsic = fonts.measureLine(text, style);
          const run = fonts.shape(text, style, size);
          const { cells, lines } = run.selection;
          return {
            intrinsic: intrinsic.width,
            offsets: intrinsic.offsets,
            width: run.width,
            height: run.height,
            clusters: run.glyphs.map((g) => g.start),
            ranges: cells.map((c) => [c.x0, lines[c.line]?.y, c.x1 - c.x0, lines[c.line]?.height]),
          };
        };
      }
      const path = '/src/shaping.ts';
      const { createShaper } = (await import(path)) as typeof import('../../src/shaping.ts');
      const provider = await createShaper(
        await (await fetch('/cli/templates/shared/fonts/Interface.ttf')).arrayBuffer(),
      );
      return (size: number) => {
        const style = { font: 'ui', size };
        const intrinsic = provider.shape(text, style, Infinity, 0);
        const run = provider.shape(text, style, size, 0);
        try {
          return {
            intrinsic: intrinsic.width,
            offsets: provider.carets(intrinsic.id),
            width: run.width,
            height: run.height,
            clusters: provider.glyphs(run.id).map((g) => g.cluster),
            ranges: (
              [
                [0, 1],
                [1, 2],
                [2, 4],
              ] as const
            ).flatMap(([a, b]) => provider.range(run.id, a, b)),
          };
        } finally {
          provider.release(run.id);
          provider.release(intrinsic.id);
        }
      };
    }
    const sample = await load();
    const ready = performance.now();
    const output = [sample(20), sample(40)];
    const end = performance.now();
    return {
      output,
      loadMs: ready - start,
      firstMs: end - ready,
      warm(count: number) {
        let total = 0;
        const before = performance.now();
        for (let i = 0; i < count; i++) total += sample(20).width + sample(40).width;
        return { ms: performance.now() - before, total };
      },
    };
  }, mode);
}
