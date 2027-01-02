#!/usr/bin/env node
// Scrolls with the system's own input while the page is blocked: with touch in Chrome on an Android emulator
// (through adb), or with the wheel in a desktop browser on Linux (through X11). Pictures of the screen tell what
// moved. An emulator is not a phone, and nothing here says how smooth the movement is.
//
//   node tests/devices/scroll.ts android|google-chrome|firefox [output folder]
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { array, errorMessage, expectShape, number, object, optional, parseJson, string } from '../../tools/lib/json.ts';
import { decodeScreenshot } from '../browser/rendered-pixels.ts';
import { CYCLE, ROW_HEIGHT, rowOf } from './scroll/rows.ts';

const [target = '', output = 'build/devices'] = process.argv.slice(2);
if (!['android', 'google-chrome', 'firefox'].includes(target)) throw new Error('Expected a browser');
mkdirSync(output, { recursive: true });
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, { maxBuffer: 2 ** 27, timeout: 30_000 });
const shell = (command: string) => run('adb', 'shell', command).toString().trim();

const isReport = object({
  page: number,
  state: string,
  errors: array(string),
  userAgent: string,
  backend: optional(string),
  presentation: optional(string),
  tiles: optional(number),
  scale: optional(number),
  viewport: optional(array(number)),
  input: optional(array(string)),
  moves: optional(number),
});
type Report = ReturnType<typeof readReport>;
const readReport = (text: string) => expectShape(parseJson(text), isReport, 'page report');
let reports: Report[] = [];
let order = 0;
/** Android keeps the pages of earlier tests open in other tabs, and they still report and ask for orders. */
let current = 0;
const strays = new Set<string>();
/** Turns whose swipe never got to the browser. */
const lost: string[] = [];
const server = await createServer({
  configFile: 'vite.browser.config.ts',
  logLevel: 'error',
  plugins: [
    {
      name: 'scroll-page',
      configureServer({ middlewares }) {
        middlewares.use('/scroll-report', (request, response) => {
          let body = '';
          request.on('data', (part) => (body += String(part)));
          request.on('end', () => {
            const report = readReport(body);
            if (report.page === current) reports.push(report);
            response.end();
          });
        });
        middlewares.use('/scroll-order', (request, response) => {
          response.setHeader('Content-Type', 'application/json');
          const page = Number(new URL(request.url ?? '', 'http://localhost').searchParams.get('page'));
          if (page !== current) {
            if (order) strays.add(`page ${page} asked for the order of page ${current}`);
            response.end('0');
            return;
          }
          response.end(String(order));
          order = 0;
        });
      },
    },
  ],
});
await server.listen();
const reported = (state: string) => reports.find((report) => report.state === state);
async function until(state: string, timeout: number) {
  for (const limit = Date.now() + timeout; Date.now() < limit; await wait(20)) {
    const found = reported(state);
    if (found) return found;
  }
  throw new Error(`The page did not report "${state}" within ${timeout} ms`);
}

interface Device {
  open: (url: string) => void;
  /** Puts a pointer over the list. */
  point: () => void;
  /** Scrolls down by part of the screen. */
  scroll: () => void;
  picture: () => Buffer;
  close: () => void;
}
function android(): Device {
  const [width = 0, height = 0] = (/(\d+)x(\d+)/.exec(shell('wm size')) ?? []).slice(1).map(Number);
  run('adb', 'reverse', 'tcp:6173', 'tcp:6173');
  // Skips Chrome's welcome screens, which a fresh device shows.
  shell('am set-debug-app --persistent com.android.chrome');
  shell('echo "chrome --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line');
  shell('pm grant com.android.chrome android.permission.POST_NOTIFICATIONS');
  const [x, from, to] = [width * 0.8, height * 0.7, height * 0.4].map(Math.round) as [number, number, number];
  const steps = Array.from({ length: 8 }, (_, i) => ['MOVE', Math.round(from + ((to - from) * (i + 1)) / 8)] as const);
  const touches = [['DOWN', from], ...steps, ['UP', to]] as const;
  return {
    open: (url) => shell(`am start -W -a android.intent.action.VIEW -d '${url}' com.android.chrome`),
    point: () => {},
    // `input swipe` places its steps by the clock, so an emulator that stalls leaves most of them out. This sends each.
    scroll: () => shell(touches.map(([action, y]) => `input motionevent ${action} ${x} ${y}`).join('; ')),
    picture: () => run('adb', 'exec-out', 'screencap', '-p'),
    close: () => shell('am force-stop com.android.chrome'),
  };
}
/** Needs a running X server with nothing else on it. */
function desktop(): Device {
  let browser: ChildProcess | undefined;
  const close = () => browser?.kill();
  return {
    open(url) {
      close();
      const profile = mkdtempSync(join(tmpdir(), 'ludic-scroll-'));
      const args =
        target === 'firefox'
          ? ['--new-instance', '--profile', profile, '--kiosk', url]
          : [`--user-data-dir=${profile}`, '--no-first-run', '--enable-unsafe-swiftshader', '--kiosk', url];
      if (target === 'firefox')
        writeFileSync(
          join(profile, 'user.js'),
          'user_pref("webgl.force-enabled", true);\nuser_pref("browser.aboutwelcome.enabled", false);\n' +
            'user_pref("datareporting.policy.dataSubmissionEnabled", false);\n',
        );
      browser = spawn(target, args, { stdio: 'ignore' });
    },
    point: () => run('xdotool', 'mousemove', '900', '400'),
    scroll: () => run('xdotool', 'click', '--repeat', '4', '--delay', '60', '5'),
    picture: () => run('import', '-window', 'root', '-depth', '8', 'png24:-'),
    close,
  };
}
const device = target === 'android' ? android() : desktop();

/** How far the list has scrolled in CSS pixels, up to whole cycles of colors, and what is wrong with the picture. */
function read(name: string, scale: number) {
  const png = device.picture();
  writeFileSync(join(output, `${name}.png`), png);
  const { width, height, channels, pixels } = decodeScreenshot(png);
  const column = (x: number, kind: (r: number, g: number, b: number) => number | undefined) => {
    const runs: { kind: number | undefined; y: number; length: number }[] = [];
    for (let y = 0; y < height; y++) {
      const at = (y * width + Math.round(x * scale)) * channels;
      const now = kind(pixels[at] ?? 0, pixels[at + 1] ?? 0, pixels[at + 2] ?? 0);
      const last = runs.at(-1);
      if (last && last.kind === now) last.length++;
      else runs.push({ kind: now, y, length: 1 });
    }
    return runs;
  };
  const size = ROW_HEIGHT * scale;
  const all = column(30, rowOf);
  // The start of a row shows where the row before it ends. A seam can have a color of its own.
  const long = all.filter(({ length }) => length > 3);
  const rows = long.filter(({ kind }, i) => kind !== undefined && long[i - 1]?.kind !== undefined);
  const first = rows[0];
  const fields = column(120, (r, g, b) => (g > 200 && r < 60 && b < 60 ? 1 : undefined)).filter(
    ({ kind, length }) => kind && Math.abs(length - 40 * scale) < 2,
  );
  const missing = column(30, (r, g, b) => (r > 200 && g > 200 && b < 60 ? 1 : undefined));
  return {
    /** With a constant for where the page is on the screen. */
    top: first && ((first.kind ?? 0) * size - first.y) / scale,
    fields: fields.length,
    /** How far the fields are from their rows, in pixels of the screen. */
    apart: Math.max(
      0,
      // A field is in the row that starts at most a row above it, which may be cut off.
      ...fields.map(({ y }) => {
        const inside = y - (first?.y ?? NaN) - ((ROW_HEIGHT - 40) / 2) * scale;
        return Math.abs(inside - Math.round(inside / size) * size);
      }),
    ),
    missing: missing.reduce((sum, { kind, length }) => sum + (kind ? length : 0), 0) / height,
  };
}
const checks: { name: string; passed: boolean; observed: unknown }[] = [];
function check(name: string, passed: boolean, observed: unknown) {
  checks.push({ name, passed, observed });
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(observed)}`);
}
const moved = (from: number | undefined, to: number | undefined) => {
  if (from === undefined || to === undefined) return NaN;
  const cycle = CYCLE * ROW_HEIGHT;
  return Math.round((((to - from) % cycle) + cycle) % cycle);
};

async function open(mode: string) {
  // A cold first start can show another page and drop the address.
  for (let tries = 0; ; tries++) {
    current++;
    reports = [];
    device.open(`http://127.0.0.1:6173/tests/devices/scroll/?mode=${mode}&page=${current}`);
    try {
      return await until('ready', 40_000);
    } catch (error) {
      if (tries === 3) throw error;
    }
  }
}
async function measure(mode: string, name: string, scale: number, tries = 0) {
  device.point();
  await wait(500);
  const before = read(`${name}-before`, scale);
  reports = [];
  order = 8000;
  await until('blocked', 5000);
  await wait(500);
  device.scroll();
  await wait(1000);
  const during = read(`${name}-during`, scale);
  // Taking the picture also kept this process from hearing the page. Let in what it said meanwhile.
  await wait(250);
  const blocked = !reported('free');
  await until('free', 20_000);
  const free = Date.now();
  await wait(500);
  let after = read(`${name}-after`, scale);
  for (; after.missing > 0 && Date.now() - free < 10_000; await wait(200)) after = read(`${name}-after`, scale);
  const settled = Date.now() - free;
  const { input = [], moves } = await until('heard', 5000);
  // A new emulator now and then loses a swipe before it gets to the browser. One that got there has to count.
  if (target === 'android' && !input.length && moved(before.top, after.top) === 0 && tries < 2) {
    lost.push(name);
    return measure(mode, name, scale, tries + 1);
  }
  const seen = { blocked, during: moved(before.top, during.top), after: moved(before.top, after.top), input, moves };
  check(`${mode}: the picture was taken while the page was blocked`, blocked, blocked);
  return { seen, during, after: { ...after, settled } };
}

let environment: unknown;
try {
  const page = await open('native');
  environment = { target, ...page };
  const scale = page.scale ?? 1;
  check('the worker draws the tiles', page.backend === 'compositor' && page.presentation === 'native', page);
  for (let turn = 1; turn <= 3; turn++) {
    const { seen, during, after } = await measure('native', `native-${turn}`, scale);
    check('native: the list scrolls while the page is blocked', seen.during > 50, seen);
    check('native: the fields stay on their rows', during.fields > 2 && during.apart <= 2, during);
    check('native: every tile is there afterwards', after.missing === 0 && after.apart <= 2, after);
  }
  // Shows that the page really could not have done it.
  await open('canvas');
  const { seen } = await measure('canvas', 'canvas', scale);
  check('canvas: the list waits for the page', seen.during === 0 && seen.after > 50, seen);
} catch (error) {
  check('the run finishes', false, errorMessage(error));
  writeFileSync(join(output, 'end.png'), device.picture());
}
writeFileSync(
  join(output, 'scroll.json'),
  `${JSON.stringify({ environment, checks, strays: [...strays], lost }, null, 2)}\n`,
);
device.close();
await server.close();
for (const stray of strays) console.log(stray);
for (const turn of lost) console.log(`${turn}: the swipe was lost and repeated`);
const failed = checks.filter(({ passed }) => !passed);
console.log(`${checks.length - failed.length} of ${checks.length} checks passed`);
process.exit(failed.length ? 1 : 0);
