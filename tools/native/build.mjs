import { writeFile, mkdir, copyFile, cp } from 'node:fs/promises';
import { join, resolve, relative } from 'node:path';
import { angle } from './angle.mjs';
import { buildHermes, bundleApplication, cache, copyNotices, exists, root, run, source } from './parts.mjs';
import dependencies from './dependencies.json' with { type: 'json' };

const output = join(root, 'build/native');
const jobs = process.env.LUDIC_NATIVE_JOBS ?? '2';
if (!/^[1-9][0-9]?$/.test(jobs)) throw new Error('LUDIC_NATIVE_JOBS must be a positive integer below 100');
if (process.platform !== 'darwin') throw new Error('The first native proof host requires macOS and Xcode');
// npm run native:build                            the default host, which draws with Skia
// npm run native:build -- --renderer compositor   the host of native/compositor, without Skia
const rendererIndex = process.argv.indexOf('--renderer');
const renderer = rendererIndex >= 0 ? process.argv[rendererIndex + 1] : 'skia';
if (renderer !== 'skia' && renderer !== 'compositor') throw new Error('--renderer takes skia or compositor');
const product = renderer === 'skia' ? 'ludic-native' : 'ludic-compositor';
await mkdir(cache, { recursive: true });
await mkdir(output, { recursive: true });
const hermes = await source('hermes');
const skia = renderer === 'skia' ? await source('skia') : undefined;
await source('yoga');
const hermesBuild = await buildHermes(hermes, jobs, ['-DCMAKE_OSX_DEPLOYMENT_TARGET=26.0']);
if (skia) {
  if (!(await exists(join(skia, 'bin/gn')))) await run('python3', ['bin/fetch-gn'], skia);
  const skiaArgs = [
    'is_debug=false',
    'is_official_build=true',
    'skia_use_metal=true',
    'skia_use_gl=false',
    'skia_enable_ganesh=true',
    'skia_enable_graphite=false',
    'skia_enable_pdf=false',
    'skia_enable_skottie=false',
    'skia_enable_svg=false',
    'skia_use_icu=false',
    'skia_use_harfbuzz=false',
    'skia_use_freetype=false',
    'skia_use_fontconfig=false',
    'skia_use_libpng_decode=false',
    'skia_use_libpng_encode=false',
    'skia_use_libjpeg_turbo_decode=false',
    'skia_use_libjpeg_turbo_encode=false',
    'skia_use_libwebp_decode=false',
    'skia_use_libwebp_encode=false',
    'skia_use_wuffs=false',
    'skia_use_zlib=false',
    'skia_use_expat=false',
    'skia_use_dng_sdk=false',
    'skia_use_piex=false',
    'skia_use_partition_alloc=false',
  ];
  await run(join(skia, 'bin/gn'), ['gen', 'out/ludic', `--args=${skiaArgs.join(' ')}`], skia);
  await run('ninja', ['-C', 'out/ludic', '-j', jobs, 'skia'], skia);
}
await run('cmake', [
  '-S',
  join(root, 'native/portable'),
  '-B',
  join(output, 'app'),
  '-G',
  'Ninja',
  '-DCMAKE_BUILD_TYPE=Release',
]);
await run('cmake', [
  ...['--build', join(output, 'app'), '-j', jobs],
  ...(skia ? [] : ['--target', product, 'ludic-contract', 'ludic-script-test']),
]);
const bundle = join(output, 'bundle');
await mkdir(bundle, { recursive: true });
const entryIndex = process.argv.indexOf('--entry');
if (entryIndex >= 0 && !process.argv[entryIndex + 1]) throw new Error('--entry requires a path');
const entry =
  entryIndex >= 0 ? resolve(root, process.argv[entryIndex + 1]) : join(root, 'examples/portable/native.tsx');
await bundleApplication(entry, bundle, 'app.js');
await run(join(hermesBuild, 'bin/hermes'), [
  '-O',
  // Or closures of a loop would all see its last turn.
  '-Xes6-block-scoping',
  // So that a busy application can be ended.
  ...(skia ? [] : ['-emit-async-break-check']),
  '-emit-binary',
  '-out',
  join(bundle, 'app.hbc'),
  join(bundle, 'app.js'),
]);
const resources = join(output, `app/${product}.app/Contents/Resources`);
await mkdir(resources, { recursive: true });
const assetsIndex = process.argv.indexOf('--assets');
if (assetsIndex >= 0) {
  if (!process.argv[assetsIndex + 1]) throw new Error('--assets requires a directory');
  await cp(resolve(root, process.argv[assetsIndex + 1]), resources, { recursive: true });
}
for (const name of ['default-font.png', 'default-font.json'])
  await copyFile(join(root, 'assets', name), join(resources, name));
await copyFile(join(bundle, 'app.hbc'), join(resources, 'app.hbc'));
if (!skia) {
  const libraries = await angle();
  const frameworks = join(resources, '../Frameworks');
  await mkdir(frameworks, { recursive: true });
  for (const name of ['libEGL.dylib', 'libGLESv2.dylib']) await copyFile(join(libraries, name), join(frameworks, name));
  await cp(join(libraries, 'licenses'), join(resources, 'licenses/angle'), { recursive: true });
  await copyFile(join(libraries, 'angle-build.json'), join(resources, 'angle-build.json'));
}
// Include upstream and bundled third-party notices with this standalone application.
await cp(join(root, 'licenses'), join(resources, 'licenses/ludic'), { recursive: true });
await copyFile(join(root, 'LICENSE'), join(resources, 'licenses/Ludic-MIT.txt'));
for (const [name, directory] of [['hermes', hermes], ...(skia ? [['skia', skia]] : [])]) {
  await copyNotices(directory, join(resources, 'licenses', name));
}
await writeFile(
  join(resources, 'native-build.json'),
  JSON.stringify(
    {
      dependencies,
      entry: relative(root, entry),
      hermesBytecode: 'compiler and runtime built from the same pinned revision',
      renderer: skia ? 'Skia Ganesh Metal' : 'Ludic compositor, OpenGL ES through ANGLE',
    },
    null,
    2,
  ) + '\n',
);
console.log(`Native application: ${join(output, `app/${product}.app`)}`);
