// Checks the hosts of native/desktop. Build them first:
//
//   npm run native:build:desktop
//   npm run native:test:desktop                  the host without windows, and the Linux host if it is built
//   npm run native:test:desktop -- --headless    only the first
//
// The Linux host needs a display, which Xvfb is enough for, and a D-Bus session for its accessibility tree:
// `dbus-run-session -- xvfb-run --auto-servernum npm run native:test:desktop`. Its last test acts from outside
// and needs more, which tests/native/desktop-access.py lists.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { doesNotMatch, match, ok, strictEqual } from 'node:assert';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, parse } from 'node:path';
import { bundleApplication, cache, root } from './parts.mjs';

const built = join(root, 'build/native/desktop');
const output = join(root, 'build/native/desktop-contracts');
await mkdir(output, { recursive: true });
await bundleApplication(join(root, 'tests/native/compositor-host.tsx'), output, 'compositor-host.js');
await bundleApplication(join(root, 'tests/native/desktop-access.tsx'), output, 'desktop-access.js');
for (const name of ['default-font.png', 'default-font.json'])
  await copyFile(join(root, 'assets', name), join(output, name));
await copyFile(join(root, 'tests/native/host-closed.js'), join(output, 'host-closed.js'));

/** @param {string} name */
const angle = (name) => join(cache, 'angle', name);
const graphics =
  process.platform === 'darwin' ? [angle('libEGL.dylib'), angle('libGLESv2.dylib')] : ['libEGL.so.1', 'libGLESv2.so.2'];
/** @type {[string, string, string[]][]} */
const hosts = [['headless', join(built, 'ludic-headless'), graphics]];
const window = join(built, 'linux/ludic-desktop');
if (!process.argv.includes('--headless') && existsSync(window)) hosts.push(['gtk', window, []]);

/**
 * @param {string} name
 * @param {string} program
 * @param {string[]} args
 */
async function run(name, program, ...args) {
  const host = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const result = { stdout: '', stderr: '' };
  host.stdout.setEncoding('utf8').on('data', (/** @type {string} */ text) => (result.stdout += text));
  host.stderr.setEncoding('utf8').on('data', (/** @type {string} */ text) => (result.stderr += text));
  let stacks = '';
  let stuck = false;
  const limit = setTimeout(() => {
    stuck = true;
    // What every thread waits for, which the log of a stuck host does not tell.
    const [tool, ...options] =
      process.platform === 'darwin'
        ? ['sample', String(host.pid), '1']
        : ['gdb', '--batch', '--nx', '-p', String(host.pid), '-ex', 'thread apply all backtrace 40'];
    const found = spawnSync(tool, options, { encoding: 'utf8', timeout: 30000 });
    stacks = found.error ? `${tool}: ${found.error.message}` : found.stdout + found.stderr;
    host.kill('SIGKILL');
  }, 60000);
  await once(host, 'close');
  clearTimeout(limit);
  const said = `${result.stdout}${result.stderr}${stacks}`;
  await writeFile(join(output, `${name}.log`), said);
  ok(!stuck, `${name}: it did not end\n${said}`);
  strictEqual(host.signalCode, null, `${name}: crashed\n${said}`);
  return { ...result, status: host.exitCode, said };
}

for (const contract of ['ludic-script-test', 'compositor/root-contract']) {
  const result = await run(parse(contract).name, join(built, contract));
  strictEqual(result.status, 0, result.said);
}
for (const [name, program, args] of hosts) {
  for (const [script, expected] of Object.entries({
    'compositor-host': /Compositor host contract passed/,
    'host-closed': /Closed windows passed/,
  })) {
    const contract = await run(`${name}-${script}`, program, ...args, join(output, `${script}.js`), '--test');
    match(contract.stdout, expected, contract.said);
    match(
      contract.stdout,
      /Native app teardown: layouts=0 nodes=0 surfaces=0\nNative host cleanup: closed 0 windows/,
      contract.said,
    );
    // GLib reports the misuse of its own functions this way, and goes on.
    doesNotMatch(contract.stderr, /CRITICAL|WARNING/, contract.said);
    strictEqual(contract.status, 0, contract.said);
  }
  for (const [fixture, expected] of Object.entries({
    'host-dispose-error': /expected error after surface disposal/,
    'host-startup-error': /expected host startup failure with live resources/,
    // Once in a timer, and once more in its close handler.
    'host-stuck': /execution has timed out[^]*execution has timed out/,
  })) {
    const file = join(root, `tests/native/${fixture}.js`);
    const result = await run(`${name}-${fixture}`, program, ...args, file, '--test');
    strictEqual(result.status, 1, `${name}, ${fixture}: expected a reported application error\n${result.said}`);
    match(result.stderr, expected, result.said);
    match(result.stdout, /Native host cleanup: closed \d windows/, result.said);
  }
  console.log(`${name}: scrolling, input, text fields, closed windows, a busy application and recovery passed.`);
}
if (hosts.length > 1) {
  const access = join(root, 'tests/native/desktop-access.py');
  const result = await run('gtk-access', 'python3', access, window, join(output, 'desktop-access.js'));
  strictEqual(result.status, 0, result.said);
  doesNotMatch(result.stderr, /CRITICAL|WARNING/, result.said);
  console.log('gtk: accessibility tools and real input events passed.');
}
