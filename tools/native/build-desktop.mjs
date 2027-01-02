// Builds the host for Linux or Windows, whichever this runs on. They draw with native/compositor.
//
//   npm run native:build:desktop                        the host and an example
//   npm run native:build:desktop -- --entry app.tsx     another application
//   npm run native:build:desktop -- --headless          only the host without windows, on any system
//
// It needs a C++23 compiler, CMake, Ninja, Python, and the development files of GTK 4.14:
// libgtk-4-dev on Ubuntu 24.04. OpenGL ES comes from the system when the host starts.
//
// Windows needs Visual Studio with C++, Clang, CMake, Ninja and Python, and ANGLE from `npm run native:angle`.
import { copyFile, cp, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildHermes, bundleApplication, cache, copyNotices, exists, root, run, source } from './parts.mjs';

const { values } = parseArgs({
  options: {
    entry: { type: 'string', default: 'examples/portable/native.tsx' },
    assets: { type: 'string' },
    headless: { type: 'boolean', default: false },
  },
});
const windows = process.platform === 'win32';
if (!values.headless && !windows && process.platform !== 'linux')
  throw new Error('This host is for Linux and Windows. Use npm run native:build on macOS');
const angle = join(cache, 'angle');
if (!values.headless && windows && !(await exists(join(angle, 'libEGL.dll'))))
  throw new Error('Run npm run native:angle first');
const jobs = process.env.LUDIC_NATIVE_JOBS ?? '2';
if (!/^[1-9][0-9]?$/.test(jobs)) throw new Error('LUDIC_NATIVE_JOBS must be a positive integer below 100');
const hermes = await source('hermes');
await source('yoga');
const compiler = await buildHermes(
  hermes,
  jobs,
  process.platform === 'darwin' ? ['-DCMAKE_OSX_DEPLOYMENT_TARGET=26.0'] : [],
);
const output = join(root, 'build/native/desktop');
await run('cmake', [
  ...['-S', join(root, 'native/desktop'), '-B', output, '-G', 'Ninja'],
  '-DCMAKE_BUILD_TYPE=Release',
  ...(windows ? ['-DCMAKE_C_COMPILER=clang', '-DCMAKE_CXX_COMPILER=clang++'] : []),
  `-DLC_DESKTOP_WINDOWS=${values.headless ? 'OFF' : 'ON'}`,
]);
const targets = ['ludic-headless', 'ludic-script-test', 'root-contract', ...(values.headless ? [] : ['ludic-desktop'])];
await run('cmake', ['--build', output, '-j', jobs, '--target', ...targets]);
if (!values.headless) {
  // A directory that holds everything but the system's own libraries.
  const application = join(output, 'application');
  await mkdir(application, { recursive: true });
  if (values.assets) await cp(resolve(root, values.assets), application, { recursive: true });
  await bundleApplication(resolve(root, values.entry), output, 'app.js');
  await run(compiler, [
    '-O',
    // Or closures of a loop would all see its last turn.
    '-Xes6-block-scoping',
    // So that a busy application can be ended.
    '-emit-async-break-check',
    ...['-emit-binary', '-out', join(application, 'app.hbc'), join(output, 'app.js')],
  ]);
  for (const name of ['default-font.png', 'default-font.json'])
    await copyFile(join(root, 'assets', name), join(application, name));
  if (windows) {
    await copyFile(join(output, 'windows/ludic-desktop.exe'), join(application, 'ludic-desktop.exe'));
    for (const name of ['libEGL.dll', 'libGLESv2.dll', 'd3dcompiler_47.dll'])
      await copyFile(join(angle, name), join(application, name));
    await cp(join(angle, 'licenses'), join(application, 'licenses/angle'), { recursive: true });
  } else await copyFile(join(output, 'linux/ludic-desktop'), join(application, 'ludic-desktop'));
  await cp(join(root, 'licenses'), join(application, 'licenses/ludic'), { recursive: true });
  await copyFile(join(root, 'LICENSE'), join(application, 'licenses/Ludic-MIT.txt'));
  await copyNotices(hermes, join(application, 'licenses/hermes'));
  console.log(`Application: ${application}`);
}
