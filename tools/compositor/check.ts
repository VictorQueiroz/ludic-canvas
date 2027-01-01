#!/usr/bin/env node
// Builds native/compositor and runs its contracts on this machine.
//
//   npm run compositor:test                  an optimized build
//   npm run compositor:test -- --sanitize    also with the address, undefined and thread sanitizers
//
// CXX selects the compiler, which must be Clang. The tests that draw use the ANGLE of WebKit on macOS and
// of Chrome or Edge on Windows, and Mesa on Linux. EGL names another library, and GLES its second file if it
// has one.
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const compiler = process.env.CXX ?? 'clang++';
const sanitize = (names: string) =>
  `-fsanitize=${names} -fno-sanitize-recover=all -fno-omit-frame-pointer -fno-optimize-sibling-calls`;

const webCore = '/System/Library/Frameworks/WebKit.framework/Versions/A/Frameworks/WebCore.framework';
function graphics(): { egl: string; gles: string } {
  if (process.env.EGL) return { egl: process.env.EGL, gles: process.env.GLES ?? process.env.EGL };
  if (process.platform === 'darwin') {
    const angle = `${webCore}/Versions/A/Frameworks/libANGLE-shared.dylib`;
    return { egl: angle, gles: angle };
  }
  if (process.platform === 'linux') return { egl: 'libEGL.so.1', gles: 'libGLESv2.so.2' };
  for (const folder of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']])
    for (const browser of ['Google/Chrome', 'Microsoft/Edge']) {
      const cwd = join(folder ?? '', browser, 'Application');
      const egl = globSync('*/libEGL.dll', { cwd }).at(-1);
      if (folder && egl) return { egl: join(cwd, egl), gles: join(cwd, egl, '../libGLESv2.dll') };
    }
  throw new Error('Found no OpenGL ES library. Set EGL, and GLES if it is another file.');
}
const { egl, gles } = graphics();

const builds = [{ name: 'release', type: 'Release', flags: '' }];
if (process.argv.includes('--sanitize'))
  builds.push(
    { name: 'address', type: 'Debug', flags: sanitize('address,undefined') },
    { name: 'thread', type: 'RelWithDebInfo', flags: sanitize('thread') },
  );

const run = (command: string, args: string[]) => execFileSync(command, args, { cwd: root, stdio: 'inherit' });
run(compiler, ['--version']);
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
    // The thread sanitizer cannot see the locks inside a driver, so the tests that draw run without it.
    ...(name === 'thread' ? [] : [`-DLC_EGL=${egl}`, `-DLC_GLES=${gles}`]),
  ]);
  run('cmake', ['--build', build, '--clean-first', '--parallel', '4']);
  // CTest otherwise succeeds when a build registers no tests.
  run('ctest', ['--test-dir', build, '--output-on-failure', '--no-tests=error']);
}
