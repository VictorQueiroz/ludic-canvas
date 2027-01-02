#!/usr/bin/env node
// Types into an installed Safari or Chrome with real system keys, a Japanese input method and the clipboard.
// Changes system settings, so run it on a hosted runner. See docs/DEVICE_QUALIFICATION.md.
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { createReport, servePage, wait, type State } from './page.ts';

const { values, positionals } = parseArgs({
  options: { output: { type: 'string', default: 'build/devices' }, keys: { type: 'string', default: 'build/keys' } },
  allowPositionals: true,
});
const browser = (['Safari', 'Google Chrome'] as const).find((name) => name === positionals[0]) ?? '';
if (!browser) throw new Error("Usage: node tests/devices/desktop.ts 'Safari'|'Google Chrome'");

const execute = promisify(execFile);
const sh = async (command: string, ...args: string[]) =>
  (await execute(command, args, { encoding: 'utf8', timeout: 20_000 })).stdout.trim();
const version = (bundle: string) => sh('defaults', 'read', `${bundle}/Contents/Info`, 'CFBundleShortVersionString');
const press = (...codes: string[]) => sh(values.keys, 'press', ...codes);
const key = { space: '49', return: '36', escape: '53', tab: '48', left: '123', right: '124', delete: '51' };
const page = await servePage();
const report = createReport(values.output);
const { check, environment } = report;
const screenshot = (name: string) => sh('screencapture', '-x', join(values.output, `${name}.png`));
const activate = (name: string = browser) =>
  sh('osascript', '-e', `tell application "System Events" to set frontmost of process "${name}" to true`);

async function open() {
  environment.macOS = await sh('sw_vers', '-productVersion');
  environment.build = await sh('sw_vers', '-buildVersion');
  environment[browser === 'Safari' ? 'Safari' : 'Chrome'] = await version(`/Applications/${browser}.app`);
  if (browser === 'Safari') await sh('open', '-a', 'Safari', `${page.url}&canvas-scroll`);
  else
    // The system starts it, as for a person. Started from here, macOS gave it no input method. The first start is slow.
    await execute(
      'open',
      [
        '-na',
        browser,
        '--args',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${join(process.cwd(), 'build/chrome-profile')}`,
        page.url,
      ],
      { timeout: 90_000 },
    );
  const limit = Date.now() + 90_000;
  while (!page.started()) {
    if (Date.now() > limit) throw new Error('The page never reported');
    await wait(250);
  }
  await activate();
  const { renderer, userAgent, frontmost } = await page.until((state) => state.frontmost && state.nodes > 6, 15_000);
  Object.assign(environment, { renderer, userAgent });
  await screenshot('open');
  if (!frontmost) throw new Error('The browser window did not come to the front');
}

const japanese = 'com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese';
const english = 'com.apple.keylayout.ABC';
const field = ({ value, selection, events }: State) => ({
  value,
  selection,
  composition: events.filter(({ type }) => type.startsWith('composition')).map(({ type }) => type.slice(11)),
});
const settled = async () => {
  // An input method answers in its own time. Take the state once it has stopped changing.
  let last = JSON.stringify(field(await page.read()));
  for (let same = 0; same < 5;) {
    const next = JSON.stringify(field(await page.read()));
    same = next === last ? same + 1 : 0;
    last = next;
  }
  return field(await page.read());
};

/** macOS can take a moment, or a second request, to hand keys to an input method. Wait for it in the plain field. */
async function startJapanese() {
  page.send('focus', 'Control');
  await page.until(({ focus }) => focus === 'Control');
  for (let attempt = 1; attempt <= 8; attempt++) {
    await sh(values.keys, 'select', japanese).catch((error: unknown) => console.error(error));
    if (attempt > 1) {
      // An application can miss a selection made by another one until it comes to the front again.
      await activate('Finder');
      await wait(500);
      await activate();
      await page.until(({ frontmost }) => frontmost);
    }
    await wait(500 * attempt);
    await page.clear();
    await press('45');
    const { events } = await page.until((state) => state.events.some(({ type }) => type === 'compositionstart'), 1500);
    const composing = events.some(({ type }) => type === 'compositionstart');
    await press(composing ? key.escape : key.delete);
    await settled();
    if (composing) {
      environment.inputMethodAttempts = [...((environment.inputMethodAttempts as number[] | undefined) ?? []), attempt];
      return;
    }
    await sh(values.keys, 'select', english);
  }
  throw new Error('The input method did not start, even in a plain field');
}

async function typeInto(label: string) {
  const steps: Record<string, ReturnType<typeof field> | string> = {};
  await startJapanese();
  page.send('focus', label);
  await page.until((state) => state.focus === label);
  await page.clear();
  await press('45', '34', '4', '31', '45');
  steps.compose = await settled();
  await press(key.space);
  steps.convert = await settled();
  await press(key.return);
  steps.commit = await settled();
  await page.clear();
  await press('45', '34');
  steps['compose again'] = await settled();
  await press(key.escape);
  await press(key.escape);
  steps.cancel = await settled();
  await sh(values.keys, 'select', english);
  await sh('bash', '-c', "printf 'a👩‍🚀é' | LC_ALL=en_US.UTF-8 pbcopy");
  await press('0,command', '9,command');
  steps.paste = await settled();
  await press(key.left, `${key.left},shift`);
  steps.select = await settled();
  await press('8,command');
  await settled();
  steps.copy = await sh('bash', '-c', 'LC_ALL=en_US.UTF-8 pbpaste');
  return steps;
}

/** Recorded, not judged: hosted machines are too uneven for a limit. */
async function measure() {
  page.send('measure');
  const { costs } = await page.until((state) => 'memory' in state.costs || state.errors.length > 0, 20_000);
  environment.fieldPictureMs = costs;
  console.log(`Drawing a field and uploading it, ms (first, median, longest): ${JSON.stringify(costs)}`);
}

async function input() {
  // Otherwise the input method converts by itself after a pause.
  await sh('defaults', 'write', 'com.apple.inputmethod.Kotoeri', 'JIMPrefLiveConversionKey', '-bool', 'false');
  environment.inputMethod = japanese;
  await open();
  await measure();
  const plain = await typeInto('Control');
  const own = await typeInto('Camp name');
  await screenshot('typed');
  const { commit, cancel, compose, copy } = plain;
  check('the input method composes in a plain field', JSON.stringify([compose, commit]).includes('日本'), plain);
  check('it cancels there too', typeof cancel === 'object' && cancel.value === '日本', cancel);
  check('an emoji copies whole there', copy === '👩‍🚀', copy);
  for (const [step, observed] of Object.entries(own))
    check(
      `the library's field does the same: ${step}`,
      JSON.stringify(observed) === JSON.stringify(plain[step]),
      observed,
    );
  const { name, value } = await page.read();
  check('the application has the same text', name === value && name !== '', { name, value });

  await startJapanese();
  page.send('focus', 'Camp name');
  await page.until(({ focus }) => focus === 'Camp name');
  await page.clear();
  await press('45', '34');
  const { composition } = await settled();
  check('the field is composing', composition.includes('start') && !composition.includes('end'), composition);
  page.send('destroy');
  const gone = await page.until(({ nodes }) => nodes === 0);
  check('destroying a root while composing removes its controls', gone.nodes === 0 && !gone.focus.startsWith('Camp'), {
    nodes: gone.nodes,
    focus: gone.focus,
  });
  await sh(values.keys, 'select', english);
  page.send('focus', 'Signal base');
  await page.until(({ focus }) => focus.startsWith('Signal base'));
  await press(key.space);
  const after = await page.until(({ sibling }) => sibling === 1);
  check('the other root still answers', after.sibling === 1 && after.errors.length === 0, {
    sibling: after.sibling,
    errors: after.errors,
  });
}

const passed = await report.run(input);
await screenshot('end');
await sh('osascript', '-e', `tell application "${browser}" to quit`).catch((error: unknown) => console.error(error));
// Chrome and the server would keep this process alive.
process.exit(passed ? 0 : 1);
