import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { encodePng } from './png.mjs';
import { Worker } from 'node:worker_threads';
import { errorCode, errorMessage, get, isArray, isObject, parseJson } from './json.mjs';

/** @import { FileHandle } from 'node:fs/promises' */
/** @import { FontAtlasConfig, FontAtlasFont } from './font-atlas-config.d.ts' */
/** @import { JsonObject } from './json.mjs' */
/** @import { CompilerJob } from './font-worker.mjs' */

/**
 * A configured face after defaults, validation and path resolution.
 * @typedef {Required<Omit<FontAtlasFont, 'characters' | 'variations'>> & { variations: Record<string, number> }} Face
 */
/** @typedef {{ output: string; fonts: Face[] }} Config */
/** @typedef {{ name: string; atlas: string; metrics: string; inputHash: string; atlasHash: string; metricsHash: string }} ManifestEntry */
/** @typedef {{ force?: boolean; log?: (message: string) => void }} GenerateOptions */
/** @typedef {{ entry: ManifestEntry; cached: true } | { entry: ManifestEntry; cached: false; atlas: Buffer; metrics: Buffer }} Result */

/** @param {string | Uint8Array} bytes */
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
/**
 * @param {string} message
 * @returns {never}
 */
function fail(message) {
  throw new Error(message);
}

/** @type {readonly string[]} */
const configKeys = /** @satisfies {(keyof FontAtlasConfig)[]} */ (['$schema', 'output', 'charset', 'fonts']);
/** @type {readonly string[]} */
const fontKeys = /** @satisfies {(keyof FontAtlasFont)[]} */ ([
  'name',
  'source',
  'size',
  'distanceRange',
  'charset',
  'characters',
  'variations',
]);

/**
 * @param {unknown} value
 * @param {readonly string[]} allowed
 * @param {string} where
 * @returns {JsonObject}
 */
function objectWithKeys(value, allowed, where) {
  if (!isObject(value)) fail(`${where} must be an object`);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`Unknown ${where} property: ${key}`);
  return value;
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @param {string} where
 * @returns {number}
 */
function number(value, fallback, min, max, where) {
  const result = value ?? fallback;
  if (typeof result !== 'number' || !Number.isFinite(result) || result < min || result > max)
    fail(`${where} must be a number between ${min} and ${max}`);
  return result;
}

/**
 * @param {unknown} value
 * @param {string} configPath
 * @returns {Config}
 */
export function validateConfig(value, configPath) {
  const config = objectWithKeys(value, configKeys, 'configuration');
  if (typeof config.output !== 'string' || !config.output.trim()) fail('output must be a nonempty directory path');
  if (!isArray(config.fonts) || config.fonts.length === 0) fail('fonts must be a nonempty array');
  const { charset } = config;
  if (charset !== undefined && (typeof charset !== 'string' || !charset.trim()))
    fail('charset must be a nonempty msdf-atlas-gen charset expression');
  /** @type {Set<string>} */
  const names = new Set();
  const fonts = config.fonts.map((entry, index) => {
    const where = `fonts[${index}]`;
    const font = objectWithKeys(entry, fontKeys, where);
    if (typeof font.name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(font.name))
      fail(`${where}.name must contain 1–64 letters, digits, hyphens or underscores`);
    if (font.name.toLowerCase() === 'font-atlas-manifest')
      fail(`${where}.name is reserved for the font atlas cache manifest: ${font.name}`);
    if (names.has(font.name.toLowerCase())) fail(`Duplicate font name: ${font.name}`);
    names.add(font.name.toLowerCase());
    if (typeof font.source !== 'string' || !font.source.trim()) fail(`${where}.source must be a font file path`);
    if (font.charset !== undefined && (typeof font.charset !== 'string' || !font.charset.trim()))
      fail(`${where}.charset must be a nonempty charset expression`);
    if (font.characters !== undefined && typeof font.characters !== 'string')
      fail(`${where}.characters must be a string`);
    const axes = font.variations ?? {};
    if (!isObject(axes)) fail(`${where}.variations must be an object of four-character axis tags and numbers`);
    /** @type {[string, number][]} */
    const variations = [];
    for (const [tag, value] of Object.entries(axes)) {
      if (!/^[A-Za-z0-9 ]{4}$/.test(tag) || typeof value !== 'number' || !Number.isFinite(value))
        fail(`${where}.variations contains an invalid axis: ${tag}`);
      variations.push([tag, value]);
    }
    const characters = [...new Set(['?', ' ', ...Array.from(font.characters ?? '')])]
      .map((char) => `0x${char.codePointAt(0)?.toString(16)}`)
      .join(', ');
    return {
      name: font.name,
      source: resolve(dirname(configPath), font.source),
      size: number(font.size, 48, 8, 128, `${where}.size`),
      distanceRange: number(font.distanceRange, 6, 1, 32, `${where}.distanceRange`),
      charset: `${font.charset ?? charset ?? '[0x20, 0x7E]'}, ${characters}`,
      variations: Object.fromEntries(variations.sort(([a], [b]) => a.localeCompare(b))),
    };
  });
  return { output: resolve(dirname(configPath), config.output), fonts };
}

/**
 * @param {string} path
 * @returns {Promise<unknown>}
 */
async function jsonFile(path) {
  try {
    return parseJson(await readFile(path, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read JSON configuration ${path}: ${errorMessage(error)}`);
  }
}

/**
 * @param {string} path
 * @param {string | Uint8Array} bytes
 */
async function atomicWrite(path, bytes) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * @param {unknown} value
 * @returns {value is ManifestEntry}
 */
const isManifestEntry = (value) =>
  isObject(value) &&
  ['name', 'atlas', 'metrics', 'inputHash', 'atlasHash', 'metricsHash'].every((key) => typeof value[key] === 'string');

/**
 * @param {ManifestEntry} entry
 * @param {string} output
 * @param {string} inputHash
 */
async function cached(entry, output, inputHash) {
  if (entry.inputHash !== inputHash || entry.atlas !== `${entry.name}.png` || entry.metrics !== `${entry.name}.json`)
    return false;
  try {
    const [atlas, metrics] = await Promise.all([
      readFile(join(output, `${entry.name}.png`)),
      readFile(join(output, `${entry.name}.json`)),
    ]);
    return digest(atlas) === entry.atlasHash && digest(metrics) === entry.metricsHash;
  } catch {
    return false;
  }
}

/**
 * @param {Face} font
 * @param {Uint8Array} fontBytes
 * @param {WebAssembly.Module} module
 * @param {string} directory
 */
async function compileFont(font, fontBytes, module, directory) {
  const work = await mkdtemp(join(directory, 'face-'));
  await writeFile(join(work, 'source.font'), fontBytes);
  await writeFile(join(work, 'charset.txt'), font.charset);
  const args = [
    'ludic-fontgen',
    '/work/source.font',
    '/work/charset.txt',
    '/work/atlas.rgba',
    '/work/metrics.json',
    String(font.size),
    String(font.distanceRange),
    ...Object.entries(font.variations).map(([tag, value]) => `${tag}=${value}`),
  ];
  /** @type {CompilerJob} */
  const workerData = { work, args, module };
  const worker = new Worker(new URL('./font-worker.mjs', import.meta.url), { workerData });
  /** @type {unknown} */
  let exitCode;
  try {
    exitCode = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Font "${font.name}" exceeded the 120-second compiler deadline`)),
        120000,
      );
      worker.once('message', (/** @type {unknown} */ code) => {
        clearTimeout(timer);
        resolve(code);
      });
      worker.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      worker.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Font worker exited before returning a result (${code})`));
      });
    });
  } finally {
    await worker.terminate();
  }
  const diagnostic = (await readFile(join(work, 'stderr.txt'), 'utf8')).trim();
  if (exitCode !== 0) fail(`Font "${font.name}" failed${diagnostic ? `: ${diagnostic}` : ` (exit ${exitCode})`}`);
  const generated = await jsonFile(join(work, 'metrics.json'));
  const kerning = await jsonFile(join(work, 'metrics.json.kerning.json'));
  if (!isArray(kerning) || kerning.length > 262144) fail(`Invalid generated kerning for ${font.name}`);
  const { atlas: layout, glyphs } = isObject(generated) ? generated : {};
  if (
    !isObject(generated) ||
    !isObject(layout) ||
    layout.type !== 'mtsdf' ||
    layout.yOrigin !== 'top' ||
    typeof layout.width !== 'number' ||
    typeof layout.height !== 'number' ||
    !isArray(glyphs) ||
    !glyphs.some((glyph) => get(glyph, 'unicode') === 63)
  )
    fail(`Invalid generated metrics for ${font.name}`);
  const raw = await readFile(join(work, 'atlas.rgba'));
  const atlas = encodePng(layout.width, layout.height, raw);
  return { atlas, metrics: Buffer.from(JSON.stringify({ ...generated, kerning }) + '\n') };
}

/**
 * Generate project-owned MTSDF atlases with the bundled, offline WASI compiler.
 * @param {string} path
 * @param {Config} config
 * @param {GenerateOptions} options
 */
async function generateUnlocked(path, config, { force = false, log = console.log }) {
  const manifestPath = join(config.output, 'font-atlas-manifest.json');
  // A missing or malformed manifest only disables the cache.
  const previous = await jsonFile(manifestPath).catch(() => undefined);
  const previousFonts = get(previous, 'fonts');
  const wasmBytes = await readFile(new URL('../assets/fontgen.wasm', import.meta.url));
  const generatorHash = digest(wasmBytes);
  const allTargets = new Set([
    manifestPath,
    ...config.fonts.flatMap((font) => [
      join(config.output, `${font.name}.png`),
      join(config.output, `${font.name}.json`),
    ]),
  ]);
  // Check existing symlinks too, before writing any generated output.
  const targetPaths = new Set(
    await Promise.all(
      [...allTargets].map(async (target) => {
        try {
          return await realpath(target);
        } catch {
          return resolve(target);
        }
      }),
    ),
  );
  if (targetPaths.has(await realpath(path))) fail('Configuration would be overwritten by generated output');
  const readInput = async (/** @type {Face} */ font) => {
    const source = await realpath(font.source).catch(() => fail(`Font source does not exist: ${font.source}`));
    if (targetPaths.has(source)) fail(`Font source would be overwritten by generated output: ${font.source}`);
    const file = await open(source, 'r');
    /** @type {Buffer} */
    let bytes;
    try {
      const size = (await file.stat()).size;
      if (size > 128 * 1024 * 1024) fail(`Font source exceeds 128 MiB: ${font.source}`);
      bytes = Buffer.alloc(size + 1);
      let length = 0;
      while (length < bytes.length) {
        const read = await file.read(bytes, length, bytes.length - length);
        if (!read.bytesRead) break;
        length += read.bytesRead;
      }
      if (length > size) fail(`Font source changed while reading: ${font.source}`);
      bytes = bytes.subarray(0, length);
    } finally {
      await file.close();
    }
    const magic = bytes.subarray(0, 4).toString('hex');
    if (!['00010000', '4f54544f', '74727565', '774f4646', '774f4632'].includes(magic))
      fail(`Unsupported font data: ${font.source}. Use a single-face outline TTF, OTF, WOFF or WOFF2 file.`);
    return {
      font,
      bytes,
      inputHash: digest(
        Buffer.concat([
          bytes,
          Buffer.from(
            JSON.stringify({
              format: 1,
              name: font.name,
              size: font.size,
              distanceRange: font.distanceRange,
              charset: font.charset,
              variations: font.variations,
              generatorHash,
            }),
          ),
        ]),
      ),
    };
  };
  const staging = await mkdtemp(join(tmpdir(), 'ludic-canvas-fonts-'));
  /** @type {Result[]} */
  const results = [];
  /** @type {WebAssembly.Module | undefined} */
  let module;
  try {
    for (const font of config.fonts) {
      const { bytes, inputHash } = await readInput(font);
      const prior = isArray(previousFonts)
        ? previousFonts.find((entry) => get(entry, 'name') === font.name)
        : undefined;
      if (!force && isManifestEntry(prior) && (await cached(prior, config.output, inputHash))) {
        results.push({ entry: prior, cached: true });
        continue;
      }
      module ??= await WebAssembly.compile(wasmBytes);
      const generated = await compileFont(font, bytes, module, staging);
      results.push({
        ...generated,
        cached: false,
        entry: {
          name: font.name,
          atlas: `${font.name}.png`,
          metrics: `${font.name}.json`,
          inputHash,
          atlasHash: digest(generated.atlas),
          metricsHash: digest(generated.metrics),
        },
      });
    }
    // A failed face leaves every existing output unchanged.
    await mkdir(config.output, { recursive: true });
    for (const result of results)
      if (!result.cached) {
        await atomicWrite(join(config.output, result.entry.atlas), result.atlas);
        await atomicWrite(join(config.output, result.entry.metrics), result.metrics);
      }
    const manifest = { version: 1, generatorHash, fonts: results.map((result) => result.entry) };
    const manifestBytes = JSON.stringify(manifest, null, 2) + '\n';
    if (JSON.stringify(previous) !== JSON.stringify(manifest)) await atomicWrite(manifestPath, manifestBytes);
    for (const result of results)
      log(
        `${result.cached ? 'Cached' : 'Generated'} ${result.entry.name}: ${result.entry.atlas} + ${result.entry.metrics}`,
      );
    return { output: config.output, fonts: results.map((result) => ({ ...result.entry, cached: result.cached })) };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function initConfig(configFile = 'ludic-canvas.fonts.json') {
  const path = resolve(configFile);
  /** @type {FontAtlasConfig} */
  const sample = {
    $schema: 'https://libraries.ludic-canvas.victorqueiroz.dev/font-atlas.schema.json',
    output: 'public/fonts',
    charset: '[0x20, 0x7E]',
    fonts: [{ name: 'interface', source: 'fonts/Interface.ttf', size: 48, distanceRange: 6 }],
  };
  await writeFile(path, JSON.stringify(sample, null, 2) + '\n', { flag: 'wx' });
  return path;
}

/**
 * Serialize writers to the same output directory; compilation failures preserve existing outputs.
 * @param {string} [configFile]
 * @param {GenerateOptions} [options]
 */
export async function generateFontAtlases(configFile = 'ludic-canvas.fonts.json', options = {}) {
  const path = resolve(configFile);
  const config = validateConfig(await jsonFile(path), path);
  await mkdir(config.output, { recursive: true });
  const lockPath = join(config.output, '.ludic-canvas-fonts.lock');
  /** @type {FileHandle} */
  let lock;
  try {
    lock = await open(lockPath, 'wx');
  } catch (error) {
    if (errorCode(error) === 'EEXIST')
      fail(`Font generation already owns ${config.output}. If a process was killed, remove ${lockPath} and retry.`);
    throw error;
  }
  try {
    return await generateUnlocked(path, config, options);
  } finally {
    await lock.close();
    await rm(lockPath, { force: true });
  }
}
