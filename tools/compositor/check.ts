#!/usr/bin/env node
// Builds native/compositor and runs its contracts on this machine.
//
//   npm run compositor:test                  an optimized build
//   npm run compositor:test -- --sanitize    also with the address, undefined and thread sanitizers
//
// CXX selects the compiler, which must be Clang. The tests that draw use the ANGLE that npm
// run native:angle has built, or else that of Playwright's WebKit on macOS and the one that
// tools/compositor/angle.sh fetches on Windows. Linux has Mesa. EGL names another library, and GLES its second
// file if it has one.
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

import { graphics } from './graphics.ts';

const root = resolve(import.meta.dirname, '../..');
const compiler = process.env.CXX ?? 'clang++';
const sanitize = (names: string) =>
  `-fsanitize=${names} -fno-sanitize-recover=all -fno-omit-frame-pointer -fno-optimize-sibling-calls`;

const { egl, gles } = graphics();

const builds = [{ name: 'release', type: 'Release', flags: '' }];
if (process.argv.includes('--sanitize'))
  builds.push(
    { name: 'address', type: 'Debug', flags: sanitize('address,undefined') },
    { name: 'thread', type: 'RelWithDebInfo', flags: sanitize('thread') },
  );

const run = (command: string, args: string[]) => execFileSync(command, args, { cwd: root, stdio: 'inherit' });
run(compiler, ['--version']);
console.log(`The tests that draw load ${egl} and ${gles}`);
run(process.execPath, ['tools/compositor/shaders.ts', '--check']);
for (const { name, type, flags } of builds) {
  const build = join('build/compositor', name);
  run('cmake', [
    ...['--fresh', '-S', 'native/compositor', '-B', build],
    // Visual Studio's generator would choose Microsoft's compiler.
    ...(process.platform === 'win32' ? ['-G', 'Ninja'] : []),
    `-DCMAKE_BUILD_TYPE=${type}`,
    `-DCMAKE_CXX_COMPILER=${compiler}`,
    `-DCMAKE_CXX_FLAGS=${flags}`,
    // Code of both languages shares containers, which the address sanitizer needs to see from both sides.
    ...(process.platform === 'darwin' ? [`-DCMAKE_OBJCXX_FLAGS=${flags}`] : []),
    // The thread sanitizer cannot see the locks inside a driver, so the tests that draw run without it.
    ...(name === 'thread' ? [] : [`-DLC_EGL=${egl}`, `-DLC_GLES=${gles}`]),
  ]);
  run('cmake', ['--build', build, '--clean-first', '--parallel', '4']);
  // CTest otherwise succeeds when a build registers no tests.
  run('ctest', ['--test-dir', build, '--output-on-failure', '--no-tests=error']);
}
