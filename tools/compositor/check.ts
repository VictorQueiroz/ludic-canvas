#!/usr/bin/env node
// Builds native/compositor and runs its contracts on this machine.
//
//   npm run compositor:test                  an optimized build
//   npm run compositor:test -- --sanitize    also with the address, undefined and thread sanitizers
//
// CXX selects the compiler, which must be Clang.
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const compiler = process.env.CXX ?? 'clang++';
const sanitize = (names: string) =>
  `-fsanitize=${names} -fno-sanitize-recover=all -fno-omit-frame-pointer -fno-optimize-sibling-calls`;

const builds = [{ name: 'release', type: 'Release', flags: '' }];
if (process.argv.includes('--sanitize'))
  builds.push(
    { name: 'address', type: 'Debug', flags: sanitize('address,undefined') },
    { name: 'thread', type: 'RelWithDebInfo', flags: sanitize('thread') },
  );

const run = (command: string, args: string[]) => execFileSync(command, args, { cwd: root, stdio: 'inherit' });
run(compiler, ['--version']);
for (const { name, type, flags } of builds) {
  const build = join('build/compositor', name);
  run('cmake', [
    ...['--fresh', '-S', 'native/compositor', '-B', build],
    // Visual Studio's generator would choose Microsoft's compiler.
    ...(process.platform === 'win32' ? ['-G', 'Ninja'] : []),
    `-DCMAKE_BUILD_TYPE=${type}`,
    `-DCMAKE_CXX_COMPILER=${compiler}`,
    `-DCMAKE_CXX_FLAGS=${flags}`,
  ]);
  run('cmake', ['--build', build, '--clean-first', '--parallel', '4']);
  // CTest otherwise succeeds when a build registers no tests.
  run('ctest', ['--test-dir', build, '--output-on-failure', '--no-tests=error']);
}
