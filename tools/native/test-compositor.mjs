// Checks the macOS host that draws with native/compositor. Build it first:
//
//   npm run native:build -- --renderer compositor
//   npm run native:test:compositor                  that build
//   npm run native:test:compositor -- --sanitize    also with the address, undefined and thread sanitizers
//
// With Skia's build as well (npm run native:build), it compares the text of both renderers.
//
// It needs a logged-in macOS session and opens a small window for a few seconds.
import { execFileSync, spawnSync } from 'node:child_process';
import { doesNotMatch, match, strictEqual } from 'node:assert';
import { copyFile, cp, mkdir, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { join, parse, resolve } from 'node:path';
import { build } from 'vite';

const root = resolve(import.meta.dirname, '../..');
const output = join(root, 'build/native/compositor-contracts');
await mkdir(output, { recursive: true });
await build({
  configFile: false,
  root,
  logLevel: 'warn',
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: {
    alias: [
      { find: /^ludic-canvas$/, replacement: join(root, 'src/core.ts') },
      { find: /^ludic-canvas\/native$/, replacement: join(root, 'src/native.ts') },
    ],
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    target: 'es2020',
    outDir: output,
    emptyOutDir: false,
    minify: false,
    lib: {
      entry: join(root, 'tests/native/compositor-host.tsx'),
      name: 'Contract',
      formats: ['iife'],
      fileName: () => 'compositor-host.js',
    },
  },
});
for (const name of ['default-font.png', 'default-font.json'])
  await copyFile(join(root, 'assets', name), join(output, name));

const cache = join(root, '.toolchain/native');
if (readdirSync(cache).some((name) => existsSync(join(cache, name, 'out/ludic/libskia.a')))) {
  const app = join(root, 'build/native/app');
  const pictures = join(output, 'text');
  await mkdir(pictures, { recursive: true });
  const jobs = process.env.LUDIC_NATIVE_JOBS ?? '2';
  execFileSync('cmake', ['--build', app, '-j', jobs, '--target', 'ludic-text-test'], { stdio: 'inherit' });
  const libraries = ['libEGL.dylib', 'libGLESv2.dylib'].map((name) => join(cache, 'angle', name));
  execFileSync(join(app, 'ludic-text-test'), [...libraries, pictures], { stdio: 'inherit' });
} else console.log('Skia is not built, so its text is not compared.');

const builds = ['app'];
if (process.argv.includes('--sanitize'))
  for (const [name, checks] of Object.entries({ address: 'address,undefined', thread: 'thread' })) {
    const directory = `build/native/app-${name}`;
    const flags = `-fsanitize=${checks} -fno-sanitize-recover=all -fno-omit-frame-pointer`;
    /** @param {string[]} args */
    const cmake = (args) => execFileSync('cmake', args, { cwd: root, stdio: 'inherit' });
    cmake([
      ...['-S', 'native/portable', '-B', directory, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=RelWithDebInfo'],
      ...[`-DCMAKE_CXX_FLAGS=${flags}`, `-DCMAKE_OBJCXX_FLAGS=${flags}`],
    ]);
    const targets = ['--target', 'ludic-compositor', 'ludic-script-test'];
    cmake(['--build', directory, '-j', process.env.LUDIC_NATIVE_JOBS ?? '2', ...targets]);
    const contents = 'ludic-compositor.app/Contents';
    await cp(join(root, 'build/native/app', contents, 'Frameworks'), join(root, directory, contents, 'Frameworks'), {
      recursive: true,
    });
    builds.push(`app-${name}`);
  }

for (const name of builds) {
  const directory = join(root, 'build/native', name);
  /**
   * @param {string} binary
   * @param {string[]} args
   */
  const run = async (binary, ...args) => {
    const result = spawnSync(join(directory, binary), args, { encoding: 'utf8', timeout: 120000 });
    const said = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    const fixture = args[0] ? parse(args[0]).name : binary;
    await writeFile(join(output, `${name}-${fixture}.log`), said);
    if (result.error) throw result.error;
    strictEqual(result.signal, null, `${name}, ${fixture}: crashed\n${said}`);
    doesNotMatch(said, /Sanitizer|runtime error/);
    return { ...result, said };
  };
  const script = await run('ludic-script-test');
  strictEqual(script.status, 0, script.said);
  const host = 'ludic-compositor.app/Contents/MacOS/ludic-compositor';
  const contract = await run(host, join(output, 'compositor-host.js'), '--test');
  match(contract.stdout, /Compositor host contract passed/, contract.said);
  match(
    contract.stdout,
    /Native app teardown: layouts=0 nodes=0 surfaces=0\nNative host cleanup: closed 0 windows/,
    contract.said,
  );
  strictEqual(contract.status, 0, contract.said);
  for (const [fixture, expected] of [
    ['host-text', /expected exit after text contract passed/],
    ['host-dispose-error', /expected error after surface disposal/],
    ['host-startup-error', /expected host startup failure with live resources/],
    // Once in a timer, and once more in its close handler.
    ['host-stuck', /execution has timed out[^]*execution has timed out/],
  ]) {
    const result = await run(host, join(root, `tests/native/${String(fixture)}.js`), '--test');
    strictEqual(result.status, 1, `${String(fixture)}: expected a reported application error\n${result.said}`);
    match(result.stderr, new RegExp(expected));
    match(result.stdout, /Native host cleanup: closed \d windows/);
  }
  console.log(`${name}: scrolling, text, input, a busy application and recovery passed.`);
}
