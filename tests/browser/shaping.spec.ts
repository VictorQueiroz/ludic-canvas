import { blankPage, comparison } from '../support/shaping-comparison.ts';
import { test, expect } from '@playwright/test';
test('only an explicit shaping request loads extra code and a font', async ({ page }) => {
  const traffic: string[] = [];
  page.on('request', (request) => {
    if (/harfbuzz|Interface\.ttf/.test(request.url())) traffic.push(request.url());
  });
  await page.goto('/tests/browser/typography/');
  await expect(page.locator('#status')).toContainText('"textWidth":40');
  expect(traffic).toEqual([]);
  const report = await page.evaluate(async () => {
    const path = '/src/shaping.ts',
      fixture = '/tests/support/text-corpus.ts',
      layout = '/src/wasm/layout.ts';
    const { createShaper } = (await import(path)) as typeof import('../../src/shaping.ts');
    const { corpus } = (await import(fixture)) as typeof import('../support/text-corpus.ts');
    const { YogaLayout } = (await import(layout)) as typeof import('../../src/wasm/layout.ts');
    const yoga = await YogaLayout.load(await (await fetch('/assets/layout.wasm')).arrayBuffer());
    const bytes = await (await fetch('/cli/templates/shared/fonts/Interface.ttf')).arrayBuffer();
    const memories: WebAssembly.Memory[] = [];
    // Instantiating bytes resolves to a pair; instantiating a module resolves to the instance.
    const instanceOf = (value: unknown) =>
      typeof value === 'object' && value && 'instance' in value && value.instance instanceof WebAssembly.Instance
        ? value.instance
        : undefined;
    for (const method of ['instantiate', 'instantiateStreaming'] as const) {
      Object.defineProperty(WebAssembly, method, {
        value: new Proxy(WebAssembly[method], {
          async apply(target, self, args) {
            const result: unknown = await Reflect.apply(target, self, args);
            const instance = result instanceof WebAssembly.Instance ? result : instanceOf(result);
            const memory = instance?.exports.memory;
            if (memory instanceof WebAssembly.Memory) memories.push(memory);
            return result;
          },
        }),
      });
    }
    const start = performance.now();
    const provider = await createShaper(bytes);
    const init = performance.now() - start;
    const memory = memories[0]?.buffer.byteLength;
    let calls = 0;
    const node = yoga.create(),
      root = yoga.create();
    yoga.insert(root, node, 0);
    const style = { size: 20, font: 'ui' };
    yoga.setMeasure(node, (width) => {
      calls++;
      const run = provider.shape('long words wrap', style, width, 0);
      provider.release(run.id);
      return [run.width, run.height];
    });
    yoga.calculate(root, 60, 200);
    yoga.calculate(root, 60, 200);
    yoga.remove(root, node);
    yoga.free(node);
    yoga.free(root);
    yoga.dispose();
    function trace() {
      const stamp = performance.now();
      for (const text of corpus) {
        const run = provider.shape(text, style, Infinity, 0);
        const offsets = provider.carets(run.id);
        if (offsets.length !== text.length + 1) throw new Error('Caret count');
        offsets.forEach((x, i) => {
          if (provider.range(run.id, i, i)[0]?.[0] !== x) throw new Error('Caret delta');
        });
        if (text === 'A\0B' && provider.glyphs(run.id).at(-1)?.cluster !== 2) throw new Error('Truncated text');
        if (text === 'A😀B' && offsets[1] !== offsets[2]) throw new Error('Split surrogate');
        provider.release(run.id);
      }
      return performance.now() - stamp;
    }
    const cold = trace(),
      warm = Array.from({ length: 20 }, trace).sort((a, b) => a - b)[9];
    const wrap = provider.shape('AB', style, 1, 0);
    const first = provider.range(wrap.id, 0, 1)[0];
    const second = provider.range(wrap.id, 1, 2)[0];
    const caret = provider.range(wrap.id, 1, 1)[0];
    if (!first || !second || !caret) throw new Error('Missing glyph range');
    if (
      first[2] !== provider.glyphs(wrap.id)[0]?.advance ||
      first[1] !== 0 ||
      second[1] !== first[3] ||
      caret[1] !== second[1] ||
      caret[2] !== 0
    )
      throw new Error('Soft wrap geometry');
    provider.release(wrap.id);
    const narrow = provider.shape('long words wrap', style, 60, 0);
    const wide = provider.shape('long words wrap', style, Infinity, 0);
    const scaled = provider.shape('long words wrap', { ...style, size: 40 }, Infinity, 0);
    if (narrow.height <= wide.height || scaled.width !== wide.width * 2) throw new Error('Measurement mismatch');
    for (const { id } of [narrow, wide, scaled]) provider.release(id);
    let rejected = false;
    try {
      await createShaper(new ArrayBuffer(8));
    } catch {
      rejected = true;
    }
    return { init, cold, warm, calls, rejected, memory, after: memories[0]?.buffer.byteLength, font: bytes.byteLength };
  });
  console.log('optional text', report);
  expect(report.rejected).toBe(true);
  expect(report.calls).toBeGreaterThan(0);
  expect(traffic.some((url) => url.includes('harfbuzz'))).toBe(true);
  await expect(page.locator('#status')).toContainText('"textWidth":40');
});

test('matched Barlow layout and UTF-16 output at two scales', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium');
  for (const mode of ['atlas', 'shaping'] as const) {
    await blankPage(page);
    const handle = await comparison(page, mode);
    const output = await handle.evaluate((result) => result.output);
    await handle.dispose();
    const atlas = mode === 'atlas';
    for (const [index, run] of output.entries()) {
      const scale = index + 1;
      expect(run.clusters).toEqual([0, 1, 2]);
      expect(run.offsets).toHaveLength(5);
      expect(run.offsets[2]).toBe(run.offsets[3]);
      const pair = (atlas ? 18.54 : 17.16) * scale;
      const missing = (atlas ? 8.26 : 7.62) * scale;
      expect(run.offsets[2]).toBeCloseTo(pair);
      expect(run.offsets[4]).toBeCloseTo(pair + missing);
      expect(run.intrinsic).toBeCloseTo(pair + missing);
      expect(run.width).toBeCloseTo(atlas ? Math.ceil(pair) : pair);
      expect(run.height).toBeCloseTo(48 * scale);
      expect(run.ranges).toHaveLength(3);
      expect(run.ranges[1]?.[0]).toBeCloseTo((atlas ? 9.12 : 7.74) * scale);
      expect(run.ranges[2]).toEqual([0, 24 * scale, expect.closeTo(missing), 24 * scale]);
    }
  }
});
