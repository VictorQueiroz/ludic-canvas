import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { createShaper } from '../../src/shaping.ts';
import { corpus } from '../../tests/support/text-corpus.ts';
const font = 'cli/templates/shared/fonts/Interface.ttf';
const lines = corpus.flatMap((s) => s.split('\n'));
const input = Buffer.concat(
  lines.flatMap((text) => {
    const count = Buffer.alloc(4);
    count.writeUInt32LE(text.length);
    return [count, Buffer.from(text, 'utf16le')];
  }),
);
const native = process.argv[2];
if (!native) throw new Error('Usage: node tools/shaping/compare.ts NATIVE_BINARY');
const { stdout, status } = spawnSync(native, [font], { input });
assert.equal(status, 0);
const provider = await createShaper(Uint8Array.from(readFileSync(font)).buffer);
let cursor = 0;
for (const text of lines) {
  const run = provider.shape(text, { font: 'ui', size: 1000 }, Infinity, 0);
  const glyphs = provider.glyphs(run.id);
  assert.equal(glyphs.length, stdout.readUInt32LE(cursor));
  cursor += 4;
  for (const glyph of glyphs) {
    assert.equal(glyph.id, stdout.readUInt32LE(cursor));
    assert.equal(glyph.cluster, stdout.readUInt32LE(cursor + 4));
    assert.equal(glyph.advance, stdout.readInt32LE(cursor + 8));
    cursor += 12;
  }
  provider.release(run.id);
}
assert.equal(cursor, stdout.length);
console.log(lines.length, 'matched native and Wasm lines');
