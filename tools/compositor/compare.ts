#!/usr/bin/env node
// Draws the same scenes with the browser renderer the package ships, with the compositor as WebAssembly, and
// with the compositor on this machine, and compares the pixels.
//
//   npm run compositor:compare                 in Chrome
//   npm run compositor:compare -- webkit       in another Playwright browser: chromium, firefox or webkit
//
// Run `npm run compositor:test` first: it builds the native program. The WebAssembly module needs a WASI
// toolchain. Without one, that part is left out with a warning, and --require-wasm makes it an error.
// COMPOSITOR_WASM names a module that is already built.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { chromium, firefox, webkit } from '@playwright/test';
import { build } from 'vite';
// Declares window.comparison.
import type {} from '../../tests/compositor/page.ts';
import { record } from '../../tests/compositor/recording.ts';
import { scenes, size } from '../../tests/compositor/scenes.ts';
import { wasmToolchain } from '../cpp/wasi.ts';
import { graphics } from './graphics.ts';

const root = resolve(import.meta.dirname, '../..');
const out = join(root, 'build/compositor/compare');
mkdirSync(out, { recursive: true });
const run = (command: string, args: string[]) => execFileSync(command, args, { cwd: root, stdio: 'inherit' });

/** The largest difference in any channel out of 255, and the share of pixels that may differ by more than one. */
type Tolerance = { channel: number; share: number };
// Rounding in the last place of a position.
const sameDriver: Tolerance = { channel: 1, share: 0 };
// Graphics drivers interpolate and filter with different precision, which shows at edges. The renderer the
// package ships differs as much between two drivers.
const otherDriver: Tolerance = { channel: 20, share: 0.02 };
// On macOS, Chrome, WebKit and the native program all draw with Metal through ANGLE.
const acrossPrograms = process.platform === 'darwin' ? sameDriver : otherDriver;
const angle = process.platform === 'darwin' ? 'metal' : 'swiftshader';

/** Checks that a renderer drew every scene, except those it is known not to draw, which are null. */
function complete<Picture extends Uint8Array | null>(
  renderer: string,
  pictures: Picture[],
  draws: (scene: (typeof scenes)[number]) => boolean = () => true,
): Picture[] {
  if (pictures.length !== scenes.length)
    throw new Error(`${renderer} drew ${pictures.length} pictures of ${scenes.length}`);
  for (const [index, scene] of scenes.entries()) {
    const expected = draws(scene) ? size * size * 4 : undefined;
    if (pictures[index]?.length !== expected) throw new Error(`${renderer} drew a wrong picture of "${scene.name}"`);
  }
  return pictures;
}

function native(): Uint8Array[] {
  const recording = join(out, 'recording.bin');
  const pictures = join(out, 'native.bin');
  writeFileSync(recording, record());
  const { egl, gles } = graphics();
  const program = join(root, 'build/compositor/release', process.platform === 'win32' ? 'capture.exe' : 'capture');
  run(program, [recording, pictures, egl, gles]);
  const bytes = readFileSync(pictures);
  const length = size * size * 4;
  const count = Math.ceil(bytes.length / length);
  const drawn = Array.from({ length: count }, (_, index) => bytes.subarray(index * length, (index + 1) * length));
  return complete('The native compositor', drawn);
}

function wasm(): Buffer | undefined {
  if (process.env.COMPOSITOR_WASM) return readFileSync(process.env.COMPOSITOR_WASM);
  const found = wasmToolchain('wasm32-wasip1.cmake');
  if (!found) {
    const message = 'No WASI toolchain: run `npm run toolchain`, or native/engine/check.sh on Linux';
    if (process.argv.includes('--require-wasm')) throw new Error(message);
    console.warn(`${message}. The WebAssembly compositor is not compared.`);
    return undefined;
  }
  const folder = 'build/compositor/web';
  run('cmake', [
    ...['--fresh', '-S', 'native/compositor', '-B', folder, '-DCMAKE_BUILD_TYPE=MinSizeRel'],
    `-DCMAKE_TOOLCHAIN_FILE=${found.file}`,
  ]);
  run('cmake', ['--build', folder, '--clean-first', '--parallel', '4']);
  return readFileSync(join(root, folder, 'compositor.wasm'));
}

async function bundle(): Promise<string> {
  const result = await build({
    root,
    configFile: false,
    logLevel: 'warn',
    build: {
      write: false,
      minify: false,
      target: 'es2022',
      lib: { entry: join(root, 'tests/compositor/page.ts'), formats: ['iife'], name: 'page' },
    },
  });
  for (const output of Array.isArray(result) ? result : [result])
    if ('output' in output) for (const file of output.output) if (file.type === 'chunk') return file.code;
  throw new Error('Vite built no page');
}

async function web(module: Buffer | undefined) {
  const name = process.argv.slice(2).find((argument) => !argument.startsWith('--')) ?? 'chrome';
  const engines = { chrome: chromium, chromium, firefox, webkit };
  const engine = Object.entries(engines).find(([key]) => key === name)?.[1];
  if (!engine) throw new Error(`Expected one of ${Object.keys(engines).join(', ')}`);
  const browser = await engine.launch({
    ...(name === 'chrome' ? { channel: 'chrome' } : {}),
    ...(engine === chromium ? { args: [`--use-angle=${angle}`, '--enable-webgl', '--ignore-gpu-blocklist'] } : {}),
  });
  try {
    const page = await browser.newPage();
    await page.addScriptTag({ content: await bundle() });
    const decode = (text: string) => Buffer.from(text, 'base64');
    const today = await page.evaluate(() => window.comparison.today());
    const compositor =
      module && (await page.evaluate((code) => window.comparison.compositor(code), module.toString('base64')));
    console.log(`${name} ${browser.version()}: ${await page.evaluate(() => window.comparison.renderer())}`);
    return {
      today: complete(
        'The renderer the package ships',
        today.map((text) => (text === null ? null : decode(text))),
        // It has no motion of its own.
        ({ motion }) => !motion,
      ),
      compositor: compositor && complete('The WebAssembly compositor', compositor.map(decode)),
    };
  } finally {
    await browser.close();
  }
}

function png(pixels: Uint8Array): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const frame = Buffer.alloc(body.length + 8);
    frame.writeUInt32BE(data.length, 0);
    body.copy(frame, 4);
    frame.writeUInt32BE(crc32(body), body.length + 4);
    return frame;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6], 8);
  const rows = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const at = (y * size + x) * 4;
      const alpha = pixels[at + 3] ?? 0;
      for (let channel = 0; channel < 4; channel++) {
        const value = pixels[at + channel] ?? 0;
        rows[y * (size * 4 + 1) + 1 + x * 4 + channel] =
          channel === 3 || !alpha ? value : Math.min(255, Math.round((value * 255) / alpha));
      }
    }
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

let failed = 0;
const report: Record<string, unknown>[] = [];
/** Leaves out a pair without a picture: `complete` has checked that none should be there. */
function compare(
  pair: string,
  left: Uint8Array | null | undefined,
  right: Uint8Array | null | undefined,
  scene: string,
  allowed: Tolerance,
) {
  if (!left || !right) return;
  let largest = 0;
  let differing = 0;
  let visible = 0;
  for (let at = 0; at < left.length; at += 4) {
    let most = 0;
    for (let channel = at; channel < at + 4; channel++)
      most = Math.max(most, Math.abs((left[channel] ?? 0) - (right[channel] ?? 0)));
    largest = Math.max(largest, most);
    if (most > 1) differing++;
    if (left[at + 3]) visible++;
  }
  const share = differing / (size * size);
  // Two empty pictures agree perfectly.
  const passed = visible > 100 && largest <= allowed.channel && share <= allowed.share;
  report.push({ pair, scene, largest, differing, passed });
  if (passed) return;
  failed++;
  const file = `${scene}-${pair}`.replaceAll(/[^a-z]+/g, '-');
  writeFileSync(join(out, `${file}-a.png`), png(left));
  writeFileSync(join(out, `${file}-b.png`), png(right));
}

const module = wasm();
const machine = native();
const { today, compositor } = await web(module);
for (const [index, { name }] of scenes.entries()) {
  compare('today and web', today[index], compositor?.[index], name, sameDriver);
  compare('web and native', compositor?.[index], machine[index], name, acrossPrograms);
  compare('today and native', today[index], machine[index], name, acrossPrograms);
}
console.table(report);
writeFileSync(join(out, 'report.json'), JSON.stringify(report, undefined, 2));
if (failed) throw new Error(`${failed} comparisons failed. The pictures are in build/compositor/compare.`);
