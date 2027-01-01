import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import * as wire from '../src/runtime/engine/wire.ts';
import { modules } from '../tools/engine/schema.ts';

// Distinct little-endian words in v1 field order. Check named reads too:
// a positional write alone cannot detect two fields trading places.
function pins({ version, Lifecycle, Channel, Geometry, Box, Draw, Range, Request }: typeof wire) {
  expect(version).toBe(1);
  function pin<K extends string>(
    layout: Record<K, (view: DataView, at: number) => number> & {
      size: number;
      write(view: DataView, at: number, ...words: number[]): void;
    },
    hex: string,
    fields: K[],
  ) {
    const bytes = Buffer.from(hex, 'hex');
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const words = fields.map((_, i) => 0xabcdef01 + i);
    expect(layout.size, 'v1 record size').toBe(bytes.length);
    expect(fields.map((key) => layout[key](data, 0))).toEqual(words);
    const output = new DataView(new ArrayBuffer(layout.size));
    layout.write(output, 0, ...words);
    expect(Buffer.from(output.buffer)).toEqual(bytes);
  }
  pin(Lifecycle, '01efcdab02efcdab03efcdab04efcdab05efcdab06efcdab07efcdab', [
    'phase',
    'handle',
    'id',
    'positionLow',
    'positionHigh',
    'velocityLow',
    'velocityHigh',
  ]);
  pin(Channel, '01efcdab02efcdab03efcdab04efcdab05efcdab06efcdab07efcdab08efcdab09efcdab0aefcdab', [
    'node',
    'generation',
    'property',
    'handle',
    'id',
    'action',
    'fromLow',
    'fromHigh',
    'targetLow',
    'targetHigh',
  ]);
  pin(Geometry, '01efcdab02efcdab03efcdab04efcdab', ['version', 'bytes', 'count', 'passes']);
  pin(Box, '01efcdab02efcdab03efcdab04efcdab05efcdab06efcdab07efcdab08efcdab', [
    'id',
    'generation',
    'parent',
    'xBits',
    'yBits',
    'widthBits',
    'heightBits',
    'removed',
  ]);
  pin(
    Draw,
    '01efcdab02efcdab03efcdab04efcdab05efcdab06efcdab07efcdab08efcdab' +
      '09efcdab0aefcdab0befcdab0cefcdab0defcdab0eefcdab0fefcdab10efcdab',
    [
      'version',
      'bytes',
      'root',
      'serial',
      'base',
      'format',
      'epoch',
      'widthBits',
      'heightBits',
      'physicalWidth',
      'physicalHeight',
      'timeLow',
      'timeHigh',
      'resources',
      'commands',
      'runs',
    ],
  );
  pin(Range, '01efcdab02efcdab03efcdab', ['reference', 'start', 'count']);
  pin(Request, '01efcdab02efcdab', ['id', 'key']);
}

it('pins v1 engine records independently of the generator', () => pins(wire));

it('rejects a same-version field insertion even after both bindings regenerate', async () => {
  mkdirSync('build', { recursive: true });
  const cwd = mkdtempSync(resolve('build/wire-'));
  try {
    for (const file of ['tools/engine/generate.ts', ...modules.flatMap((m) => m.sources)]) {
      mkdirSync(join(cwd, dirname(file)), { recursive: true });
      copyFileSync(file, join(cwd, file));
    }
    for (const dir of ['src/platform', 'native/portable', 'src/runtime/engine', 'src/wasm'])
      mkdirSync(join(cwd, dir), { recursive: true });
    const schema = 'tools/engine/schema.ts';
    writeFileSync(
      join(cwd, schema),
      readFileSync(schema, 'utf8').replace("Request: ['id', 'key']", "Request: ['id', 'flags', 'key']"),
    );
    execFileSync(process.execPath, ['tools/engine/generate.ts'], { cwd });
    expect(readFileSync(join(cwd, 'native/engine/wire.hpp'), 'utf8')).toContain('std::uint32_t flags');
    const changed = (await import(pathToFileURL(join(cwd, 'src/runtime/engine/wire.ts')).href)) as typeof wire;
    expect(changed.version).toBe(1);
    expect(changed.Request.size).toBe(12);
    expect(() => pins(changed)).toThrow(/v1 record size/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
