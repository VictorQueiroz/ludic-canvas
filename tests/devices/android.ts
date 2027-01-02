#!/usr/bin/env node
// Touches Chrome in an Android emulator through adb: taps, a drag and the on-screen keyboard.
// It is not a physical phone, and its timing says nothing about one. See docs/DEVICE_QUALIFICATION.md.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { present } from '../../src/present.ts';
import { createReport, servePage, wait, type State } from './page.ts';

const output = process.argv[2] ?? 'build/devices';
const adb = (...args: string[]) =>
  execFileSync('adb', args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 2 ** 26 }).trim();
const shell = (command: string) => adb('shell', command);
const page = await servePage();
const report = createReport(output);
const { check, environment } = report;
const screenshot = (name: string) =>
  writeFileSync(
    join(output, `${name}.png`),
    execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 2 ** 26, timeout: 30_000 }),
  );
const keyboardShown = () => /mInputShown=true/.test(shell('dumpsys input_method'));

const passed = await report.run(async () => {
  environment.android = shell('getprop ro.build.version.release');
  environment.device = shell('getprop ro.product.model');
  const [width = 0, height = 0] = (/(\d+)x(\d+)/.exec(shell('wm size')) ?? []).slice(1).map(Number);
  // The emulator reports a hardware keyboard, which hides the keys on screen.
  shell('settings put secure show_ime_with_hard_keyboard 1');
  adb('reverse', 'tcp:6173', 'tcp:6173');
  // Skips Chrome's welcome screens, which a fresh device shows.
  shell('am set-debug-app --persistent com.android.chrome');
  shell('echo "chrome --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line');
  shell('pm grant com.android.chrome android.permission.POST_NOTIFICATIONS');
  const open = () => shell(`am start -W -a android.intent.action.VIEW -d '${page.url}' com.android.chrome`);
  // A cold first start can show the new tab page and drop the address.
  let opened = 0;
  while (!page.started() && opened < 4) {
    open();
    opened++;
    for (let tries = 0; tries < 30 && !page.started(); tries++) await wait(1000);
  }
  environment.opened = opened;
  const ready = await page.until((state) => state.nodes > 6 && state.frames > 120, 30_000);
  environment.renderer = ready.renderer;
  environment.userAgent = ready.userAgent;
  environment.chrome = /versionName=(\S+)/.exec(shell('dumpsys package com.android.chrome'))?.[1];
  environment.viewport = ready.viewport;
  screenshot('open');
  await wait(1000);

  // Only the browser knows where its toolbar ends. Touch an empty place, and compare.
  const settled = await page.read();
  await page.clear();
  const empty = Math.round(height * 0.85);
  // A new emulator now and then loses its first touch, and the log does not say why. Nothing is checked yet: the
  // page itself listens, not the library. Count what was lost. Every later touch has to arrive.
  const probe = () => shell(`input tap ${Math.round(width * 0.9)} ${empty}`);
  probe();
  let touched = await page.until(({ events }) => events.length >= 2);
  let lost = 0;
  for (; !touched.events.length && lost < 2; lost++) {
    probe();
    touched = await page.until(({ events }) => events.length >= 2);
  }
  environment.lostTouches = lost;
  const offset = empty - Number(Reflect.get(present(touched.events[0], 'the first touch'), 'y'));
  environment.pageTop = offset;
  const center = (state: State, name: string) => {
    const [x, y] = present(state.boxes[name], name);
    return [Math.round(present(x, 'x')), Math.round(offset + present(y, 'y'))] as const;
  };
  const tap = async (name: string) => shell(`input tap ${center(await page.read(), name).join(' ')}`);

  await page.clear();
  await tap('Add supplies');
  const pressed = await page.until(({ count }) => count === 1);
  check('a tap presses once', pressed.count === 1, pressed.count);
  const kinds = [
    ...new Set(pressed.events.map((event) => `${event.type} ${String(Reflect.get(event, 'pointerType'))}`)),
  ];
  check('it arrives as touch', kinds.join() === 'pointerdown touch,pointerup touch', kinds);

  const [x, y] = center(pressed, 'Journal');
  shell(`input swipe ${x} ${y + 100} ${x} ${y - 100} 250`);
  const dragged = await page.until(({ scroll }) => scroll > 0);
  check('a drag scrolls the panel and presses nothing', dragged.scroll > 0 && dragged.count === 1, {
    scroll: dragged.scroll,
    count: dragged.count,
  });

  await tap('Camp name');
  const focused = await page.until(({ focus }) => focus === 'Camp name');
  // Android says so before the keyboard has drawn, which takes the first one a while. The page shrinks when it has.
  const full = present(settled.viewport[2], 'height');
  const raised = await page.until(({ viewport }) => present(viewport[2], 'height') < full - 100, 40_000);
  const shown = keyboardShown();
  writeFileSync(
    join(output, 'keyboard.txt'),
    ['get secure default_input_method', 'get secure show_ime_with_hard_keyboard']
      .map((query) => `${query}: ${shell(`settings ${query}`)}\n`)
      .join('') + shell('dumpsys window InputMethod; dumpsys input_method; dumpsys input | grep -i keyboard'),
  );
  await wait(1000);
  screenshot('keyboard');
  check('tapping the field opens the on-screen keyboard', shown && focused.focus === 'Camp name', {
    shown,
    focus: focused.focus,
  });
  const visible = present(raised.viewport[2], 'visible height');
  check('the keyboard takes room from the page', visible < full - 100, {
    before: settled.viewport[2],
    after: visible,
  });
  // Press the keyboard's own keys, so that text arrives from the input method.
  const dump = () => shell('uiautomator dump --windows /sdcard/windows.xml > /dev/null; cat /sdcard/windows.xml');
  let windows = dump();
  // While it is still setting itself up, the keyboard has closed on its own with the field still focused. A person
  // taps again. Count it, and keep the device's log below.
  let reopened = 0;
  while (!/content-desc="b"/i.test(windows) && (await page.read()).focus === 'Camp name' && reopened < 3) {
    reopened++;
    await tap('Camp name');
    await wait(3000);
    windows = dump();
  }
  environment.keyboardReopened = reopened;
  writeFileSync(join(output, 'windows.xml'), windows);
  for (const letter of 'base') {
    const bounds = new RegExp(`content-desc="${letter}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`, 'i').exec(
      windows,
    );
    if (!bounds) throw new Error(`The keyboard shows no "${letter}"`);
    const [left = 0, upper = 0, right = 0, lower = 0] = bounds.slice(1).map(Number);
    shell(`input tap ${Math.round((left + right) / 2)} ${Math.round((upper + lower) / 2)}`);
    await wait(300);
  }
  const typed = await page.until(({ name }) => name.toLowerCase() === 'base');
  screenshot('typed');
  check('its keys type into the field', typed.name.toLowerCase() === 'base' && typed.name === typed.value, {
    name: typed.name,
    value: typed.value,
    events: typed.events.map(({ type }) => type),
  });
  shell('input keyevent KEYCODE_BACK');
  const lowered = await page.until((state) => present(state.viewport[2], 'height') > visible + 100, 15_000);
  // The system says so a little after the page has its room back.
  for (let tries = 0; tries < 20 && keyboardShown(); tries++) await wait(250);
  const hidden = !keyboardShown();
  check('closing it gives the room back', hidden && present(lowered.viewport[2], 'height') > visible + 100, {
    hidden,
    height: lowered.viewport[2],
  });

  await tap('Open map');
  const dialog = await page.until(({ focus }) => focus === 'Close map');
  check('a tap opens the dialog and focus moves into it', dialog.focus === 'Close map', dialog.focus);
  await wait(500);
  await tap('Close map');
  const closed = await page.until(({ boxes }) => !boxes['Close map']);
  check('a tap closes it', !closed.boxes['Close map'], closed.focus);

  page.send('destroy');
  await page.until(({ nodes }) => nodes === 0);
  await tap('Signal base');
  const sibling = await page.until((state) => state.sibling === 1);
  check('the other root still answers after the first is destroyed', sibling.sibling === 1 && !sibling.errors.length, {
    sibling: sibling.sibling,
    errors: sibling.errors,
  });
  environment.screen = [width, height];
});
screenshot('end');
writeFileSync(join(output, 'logcat.txt'), shell('logcat -d -v time'));
process.exit(passed ? 0 : 1);
