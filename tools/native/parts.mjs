// What the builds of every native host share: pinned sources, Hermes and an application's bundle.
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { build } from 'vite';
import dependencies from './dependencies.json' with { type: 'json' };

export const root = resolve(import.meta.dirname, '../..');
export const cache = join(root, '.toolchain/native');

export const exists = async (/** @type {string} */ path) =>
  access(path).then(
    () => true,
    () => false,
  );
/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} [cwd]
 */
export async function run(command, args, cwd = root) {
  console.log(`[native] ${command} ${args.join(' ')}`);
  /** @type {Promise<void>} */
  const exited = new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`))));
  });
  await exited;
}
/** @param {keyof typeof dependencies} name */
export async function source(name) {
  const dep = dependencies[name];
  const archive = join(cache, `${name}.tar.gz`);
  const directory = join(cache, `${name}-${dep.revision}`);
  await mkdir(cache, { recursive: true });
  if (!(await exists(archive))) {
    const response = await fetch(dep.url);
    if (!response.ok) throw new Error(`${dep.url}: ${response.status}`);
    await writeFile(archive, new Uint8Array(await response.arrayBuffer()));
  }
  if (
    createHash('sha256')
      .update(await readFile(archive))
      .digest('hex') !== dep.sha256
  )
    throw new Error(`${name} source archive checksum mismatch`);
  if (!(await exists(directory))) await run('tar', ['-xzf', archive, '-C', cache]);
  return directory;
}

/**
 * Builds the engine's library and its compiler, and returns where they are.
 *
 * @param {string} directory
 * @param {string} jobs
 * @param {string[]} [platform]
 */
export async function buildHermes(directory, jobs, platform = []) {
  const output = join(cache, 'hermes-build');
  await run('cmake', [
    ...['-S', directory, '-B', output, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', ...platform],
    '-DHERMES_ENABLE_TEST_SUITE=OFF',
    '-DHERMES_ENABLE_DEBUGGER=OFF',
    '-DHERMES_ENABLE_INTL=OFF',
    '-DHERMES_ENABLE_NAPI=OFF',
    '-DHERMES_ENABLE_CORE_EXTENSIONS=OFF',
    '-DHERMES_ENABLE_CONTRIB_EXTENSIONS=OFF',
    '-DHERMESVM_ALLOW_JIT=0',
    '-DHERMESVM_INTERNAL_JAVASCRIPT_NATIVE=OFF',
  ]);
  await run('cmake', ['--build', output, '--target', 'hermes', 'hermesvm_a', '-j', jobs]);
  return output;
}

/**
 * One script with the application, React and Ludic Canvas.
 *
 * @param {string} entry
 * @param {string} outDir
 * @param {string} name
 */
export async function bundleApplication(entry, outDir, name) {
  await build({
    configFile: false,
    root,
    oxc: { jsx: { runtime: 'automatic', importSource: 'react' } },
    resolve: {
      alias: [
        { find: /^ludic-canvas$/, replacement: join(root, 'src/core.ts') },
        { find: /^ludic-canvas\/core$/, replacement: join(root, 'src/core.ts') },
        { find: /^ludic-canvas\/native$/, replacement: join(root, 'src/native.ts') },
      ],
    },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      target: 'es2020',
      outDir,
      emptyOutDir: false,
      minify: false,
      sourcemap: true,
      lib: { entry, name: 'LudicApp', formats: ['iife'], fileName: () => name },
    },
  });
}

/**
 * Copies the licenses of a source directory and of everything inside it.
 *
 * @param {string} directory
 * @param {string} output
 */
export async function copyNotices(directory, output) {
  for (const file of await readdir(directory, { recursive: true })) {
    if (!/(^|\/)(LICENSE[^/]*|COPYING[^/]*|NOTICE[^/]*)$/i.test(file) || file.startsWith('out/')) continue;
    const destination = join(output, file);
    if (!(await stat(join(directory, file))).isFile()) continue;
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(directory, file), destination);
  }
}
