import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { createShaper } from '../src/shaping.ts';
import { DrawOp, Text } from '../src/core.ts';
import { commands, createMotionHarness } from './support/motion-harness.ts';
import { nth, exactly } from './support/narrow.ts';
import { corpus } from './support/text-corpus.ts';

const bytes = (path: string) => Uint8Array.from(readFileSync(path)).buffer;
const face = bytes('cli/templates/shared/fonts/Interface.ttf');
const style = { font: 'ui', size: 20 };

test('refuses unsupported scripts, bidi overrides and an unavailable face chain', async () => {
  const provider = await createShaper(face);
  for (const text of ['ب', 'Aא', 'Aक', 'Aก', 'A漢', 'A\u202eV'])
    expect.soft(() => provider.shape(text, style, 30, 0), text).toThrow(/Unsupported/);
  expect(() => provider.shape('AV', { ...style, font: ['ui', 'symbols'] }, 30, 0)).toThrow(/Unsupported/);
  for (const text of corpus) {
    const run = provider.shape(text, style, 30, 0);
    expect(provider.carets(run.id)).toHaveLength(text.length + 1);
    provider.release(run.id);
  }
});

test('rejects broken faces', async () => {
  for (const data of [new ArrayBuffer(0), face.slice(0, 64)]) await expect(createShaper(data)).rejects.toThrow();
});

test('the painted paragraph owns wrapped UTF-16 geometry; atlas siblings stay independent', async ({
  onTestFinished,
}) => {
  const atlas = createMotionHarness();
  onTestFinished(atlas.destroy);
  const text = 'AV😀';
  const checkAtlas = async () => {
    const frame = await atlas.render(<Text style={{ fontSize: 20 }}>{text}</Text>);
    expect(commands(frame, DrawOp.TextRun)).toHaveLength(0);
    expect(commands(frame, DrawOp.Glyph)).toHaveLength(3);
    expect(atlas.root.measureText(text, { fontSize: 20 }).offsets).toEqual([0, 12, 24, 24, 36]);
  };
  await checkAtlas();
  // Barlow AV: 456 + 471 - 69 font units. Space Mono: two 612-unit advances.
  for (const [data, first, pair, missing, linesAt25] of [
    [face, 7.74, 17.16, 7.62, 1],
    [bytes('examples/kestrel-survey/src/telemetry/fonts/SpaceMono-Regular.ttf'), 12.24, 24.48, 12.24, 2],
  ] as const) {
    const provider = await createShaper(data);
    const shape = vi.spyOn(provider, 'shape');
    const ui = createMotionHarness({ nativeText: provider, scale: 2 });
    onTestFinished(ui.destroy);
    const fixed = await ui.render(<Text style={{ width: 25, fontSize: 20 }}>{text}</Text>);
    const [label] = exactly(commands(fixed, DrawOp.TextRun), 1);
    const [, y, , height] = nth(provider.range(nth(label, 1), 2, 4), 0);
    expect(y).toBe((linesAt25 - 1) * height);
    let id = 0;
    for (const factor of [1, 2]) {
      const fontSize = 20 * factor;
      const width = Math.ceil(pair * factor);
      const small = await ui.render(<Text style={{ width, fontSize: fontSize / 2 }}>{text}</Text>);
      const [prior] = exactly(commands(small, DrawOp.TextRun), 1);
      expect(nth(provider.range(nth(prior, 1), 2, 4), 0)[1]).toBe(0);
      const frame = await ui.render(<Text style={{ width, fontSize }}>{text}</Text>);
      const [draw] = exactly(commands(frame, DrawOp.TextRun), 1);
      expect(draw[4]).toBe(2);
      expect(commands(frame, DrawOp.Glyph)).toHaveLength(0);
      id = nth(draw, 1);
      const result = shape.mock.results.at(-1);
      if (result?.type !== 'return') throw new Error('No painted paragraph');
      const run = result.value;
      expect(run.id).toBe(id);
      expect(run.width).toBeCloseTo(pair * factor);
      const glyphs = provider.glyphs(id);
      const [a, v, box] = exactly([...glyphs], 3);
      expect(glyphs.map((g) => g.cluster)).toEqual([0, 1, 2]);
      expect(v.x).toBeCloseTo(first * factor);
      expect(v.x + v.advance).toBeCloseTo(pair * factor);
      expect(box).toMatchObject({ id: 0, x: 0, advance: missing * factor });
      const intrinsic = ui.root.measureText(text, { fontSize });
      expect(intrinsic.width).toBeCloseTo((pair + missing) * factor);
      expect(intrinsic.width).toBeCloseTo(a.advance + v.advance + box.advance);
      const h = intrinsic.height;
      expect(run.height).toBeCloseTo(2 * h);
      expect(box.y - a.y).toBeCloseTo(h);
      expect(provider.carets(id)).toEqual([0, v.x, 0, 0, box.advance]);
      expect(provider.range(id, 0, 2)).toEqual([[0, 0, v.x + v.advance, h]]);
      expect(provider.range(id, 3, 3)).toEqual([[0, h, 0, h]]);
      expect(provider.range(id, 2, 4)).toEqual([[0, h, box.advance, h]]);
      expect(() => provider.range(id, 0, 4)).toThrow(/one line/);
    }
    await checkAtlas();
    ui.destroy();
    expect(() => provider.glyphs(id)).toThrow(/Released/);
    await checkAtlas();
  }
});
