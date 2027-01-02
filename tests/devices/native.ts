#!/usr/bin/env node
// Checks the macOS host the way desktop.ts checks a browser: a Japanese input method and the clipboard on
// two windows. Build it with: npm run native:build -- --entry tests/devices/fixture/native.tsx
import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs, promisify } from 'node:util';
import { array, boolean, expectShape, number, object, optional, parseJson, string } from '../../tools/lib/json.ts';
import { createReport, wait } from './page.ts';

const { values } = parseArgs({
  options: {
    output: { type: 'string', default: 'build/devices' },
    keys: { type: 'string', default: 'build/keys' },
    app: { type: 'string', default: 'build/native/app/ludic-native.app/Contents/MacOS/ludic-native' },
  },
});

const execute = promisify(execFile);
const sh = async (command: string, ...args: string[]) =>
  (await execute(command, args, { encoding: 'utf8', timeout: 20_000 })).stdout.trim();
const press = (...codes: string[]) => sh(values.keys, 'press', ...codes);
const key = { space: '49', return: '36', escape: '53', left: '123', delete: '51' };
const report = createReport(values.output);
const { check, environment } = report;
const screenshot = (name: string) => sh('screencapture', '-x', join(values.output, `${name}.png`));

// The host's input method defaults must be in place before it starts.
await sh('defaults', 'write', 'com.apple.inputmethod.Kotoeri', 'JIMPrefLiveConversionKey', '-bool', 'false');
const app = spawn(values.app, [], { stdio: ['ignore', 'pipe', 'pipe'] });
const errors: string[] = [];
// The system's text input writes about itself here as well. That is kept in the report, but is no failure of the host.
const system: string[] = [];
const fromSystem = /^\S+ \S+ ludic-native\[\d+:\d+\] (TSM |error messaging the mach port for IMK)/;
createInterface({ input: app.stderr }).on('line', (line) => (fromSystem.test(line) ? system : errors).push(line));
const isState = object({ name: string, count: number, sibling: number, scroll: number, destroyed: boolean });
let state = { name: '', count: -1, sibling: 0, scroll: 0, destroyed: false };
createInterface({ input: app.stdout }).on('line', (line) => {
  if (line.startsWith('{')) state = expectShape(parseJson(line), isState, 'host state');
});
const pid = String(app.pid);
const isElement = object({ role: string, label: string, selection: optional(array(number)) });
const focused = async () => {
  const text = await sh(values.keys, 'focused', pid);
  const element = expectShape(parseJson(text), isElement, 'focused element');
  const value: unknown = Reflect.get(element, 'value');
  return { ...element, value: typeof value === 'string' ? value : '' };
};
const observe = async () => ({ ...state, errors, focus: (await focused()).label });
const until = async (wanted: (observed: Awaited<ReturnType<typeof observe>>) => boolean, timeout = 5000) => {
  const limit = Date.now() + timeout;
  let latest = await observe();
  while (!wanted(latest) && Date.now() < limit) {
    await wait(100);
    latest = await observe();
  }
  return latest;
};
const raise = async (title: string) => {
  await sh(values.keys, 'raise', pid, title);
  await wait(500);
};
const focus = async (label: string) => {
  await raise(label === 'Signal base' ? 'Second camp' : 'First camp');
  await sh(values.keys, 'focus', pid, label);
  await until((observed) => observed.focus.startsWith(label));
};
const breakCamp = async () => {
  await raise('Second camp');
  await sh(values.keys, 'act', pid, 'Break camp soon');
};

async function open() {
  environment.macOS = await sh('sw_vers', '-productVersion');
  environment.build = await sh('sw_vers', '-buildVersion');
  for (let tries = 0; state.count < 0; tries++) {
    if (tries > 100) throw new Error(`The host did not start: ${errors.join('')}`);
    await wait(200);
  }
  // The application renders before its windows have drawn and told the system what they hold.
  for (let tries = 0; ; tries++) {
    const tree = await sh(values.keys, 'tree', pid);
    if (tree.includes('Camp name') && tree.includes('Signal base')) break;
    if (tries > 100) throw new Error(`The windows stayed empty: ${tree} ${errors.join('')}`);
    await wait(200);
  }
  await raise('First camp');
  await screenshot('open');
  environment.tree = parseJson(await sh(values.keys, 'tree', pid));
}

/** The field once it has stopped changing: an input method answers in its own time. */
const settled = async () => {
  let last = '';
  for (let same = 0; same < 4;) {
    const { value, selection } = await focused();
    const next = JSON.stringify({ value, selection, name: state.name });
    same = next === last ? same + 1 : 0;
    last = next;
    await wait(100);
  }
  const { value, selection } = await focused();
  return { value, selection, name: state.name };
};
const erase = () => press('0,command', key.delete);

async function input() {
  const japanese = 'com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese';
  const english = 'com.apple.keylayout.ABC';
  environment.inputMethod = japanese;
  environment.system = system;
  await open();
  await focus('Camp name');
  // macOS can take a moment, or a second request, to hand keys to an input method.
  const start = async () => {
    for (let attempt = 1; attempt <= 8; attempt++) {
      await sh(values.keys, 'select', japanese).catch((error: unknown) => console.error(error));
      if (attempt > 1) {
        // An application can miss a selection made by another one until it comes to the front again.
        await sh('open', '-a', 'Finder');
        await wait(500);
        await focus('Camp name');
      }
      await wait(500 * attempt);
      await press('45', '34');
      const { value } = await settled();
      if (value.includes('に')) return;
      await erase();
      await sh(values.keys, 'select', english);
    }
    throw new Error('The input method did not start');
  };
  await erase();
  await start();
  await press('4', '31', '45');
  const compose = await settled();
  check('the field shows the composition', compose.value === 'にほn', compose);
  await press(key.space);
  const convert = await settled();
  check('space converts it', convert.value === '日本', convert);
  await press(key.return);
  const commit = await settled();
  check('return commits it to the application', commit.value === '日本' && commit.name === '日本', commit);
  await press('45', '34');
  const again = await settled();
  check('a second composition follows the text', again.value === '日本に', again);
  await press(key.escape, key.escape);
  const cancel = await settled();
  check('escape takes it back', cancel.value === '日本' && cancel.name === '日本', cancel);

  await sh(values.keys, 'select', english);
  await sh('bash', '-c', "printf 'a👩‍🚀é' | LC_ALL=en_US.UTF-8 pbcopy");
  await press('0,command', '9,command');
  const paste = await settled();
  check('pasted text reaches the application', paste.value === 'a👩‍🚀é' && paste.name === 'a👩‍🚀é', paste);
  await press(key.left, `${key.left},shift`);
  const select = await settled();
  check('the arrow keys select a whole emoji', JSON.stringify(select.selection) === '[1,6]', select);
  await press('8,command');
  await settled();
  const copy = await sh('bash', '-c', 'LC_ALL=en_US.UTF-8 pbpaste');
  check('copy copies it whole', copy === '👩‍🚀', copy);
  await screenshot('typed');

  await erase();
  await start();
  await erase();
  await breakCamp();
  await focus('Camp name');
  await press('45', '34');
  const composing = await settled();
  check('the field is composing', composing.value === 'に' && !state.destroyed, composing);
  const gone = await until(({ destroyed }) => destroyed, 10_000);
  const tree = await sh(values.keys, 'tree', pid);
  check('destroying the first root then closes its window', gone.destroyed && !tree.includes('First camp'), tree);
  await sh(values.keys, 'select', english);
  await focus('Signal base');
  await press(key.space);
  const after = await until(({ sibling }) => sibling === 1);
  check('the other root still answers', after.sibling === 1 && errors.length === 0, { sibling: after.sibling, errors });
}

const passed = await report.run(input);
check('the host is still running', app.exitCode === null, { exitCode: app.exitCode, errors });
await screenshot('end');
app.kill();
process.exit(passed && app.exitCode === null ? 0 : 1);
