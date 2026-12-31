// Measures the compositor prototype in a production build. An operator runs it by hand; CI does not.
//
//   node tests/benchmarks/threading/compositor/measure.ts [chrome|chromium|webkit|firefox] [output.json] [repeats] [parts]
//
// Parts are `motion`, `fields` and `rest`, comma separated. Each takes about a minute, and adds its results
// to the output file.
//
// Set EGL (and GLES, if separate) to a native OpenGL ES library to run the native host as well.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium, firefox, webkit } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { buildPage, serve } from '../serve.ts';
import { buildNative, buildWasm, out, writeShaders } from './build.ts';
import type { Options, Prototype, openPrototype } from './page.ts';
import type { openTiles } from './tiles.ts';

const [browserName = 'chrome', output, times = '3', parts = 'motion,fields,rest'] = process.argv.slice(2);
const wants = (part: string) => parts.split(',').includes(part);
const report: Record<string, unknown> = {};
const site = join(out, 'site');
writeShaders();
const wasm = buildWasm();
await buildPage(import.meta.dirname, site, ['index.html', 'tiles.html']);
copyFileSync(wasm, join(site, 'compositor.wasm'));
for (const file of ['vertex.glsl', 'fragment.glsl'].map((name) => join(out, name)))
  copyFileSync(file, join(site, file.slice(out.length + 1)));
const { origin, close } = await serve(site);

const engine = { chrome: chromium, chromium, webkit, firefox }[browserName];
if (!engine) throw new Error('Expected chrome, chromium, webkit or firefox');
const chromiumBased = engine === chromium;
const launch = (): Promise<Browser> =>
  engine.launch({
    ...(browserName === 'chrome' ? { channel: 'chrome' } : {}),
    // Machines without a graphics card.
    firefoxUserPrefs: { 'webgl.force-enabled': true },
  });
const browser = await launch();
const version = browser.version();
const viewport = { width: 1000, height: 700 };

declare global {
  interface Window {
    openPrototype: typeof openPrototype;
    openTiles: typeof openTiles;
    prototype: Prototype;
  }
}
async function visit(options: Options, context?: Parameters<Browser['newPage']>[0]) {
  const page = await browser.newPage({ viewport, ...context });
  page.on('pageerror', (error) => console.error(error));
  await page.goto(`${origin}/`);
  await page.evaluate(async (value) => {
    window.prototype = await window.openPrototype(value);
  }, options);
  // Let the first frames settle.
  await page.waitForTimeout(150);
  return page;
}

const quantile = (values: number[], q: number) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))] ?? NaN;
const round = (value: number) => Number(value.toFixed(2));
const spread = (values: number[]) => ({
  p50: round(quantile(values, 0.5)),
  p95: round(quantile(values, 0.95)),
  max: round(quantile(values, 1)),
  n: values.length,
});
type Load = { after: number; ms: number; every?: number };
const loads: Record<string, Load | undefined> = {
  quiet: undefined,
  'page blocked 40 of every 100 ms': { after: 50, ms: 40, every: 100 },
  'page blocked once for 1000 ms': { after: 100, ms: 1000 },
};

/** Springs and a coasting list for two seconds: how evenly are frames submitted? */
async function motion(options: Options, load: Load | undefined) {
  const page = await visit(options);
  const logs = await page.evaluate(async (work) => {
    const { prototype } = window;
    prototype.clear();
    const begin = performance.timeOrigin + performance.now();
    prototype.toggle();
    prototype.fling(4000);
    if (work) prototype.load(work.after, work.ms, work.every);
    await new Promise((done) => setTimeout(done, 2300));
    return { begin, startup: prototype.startup, ...prototype.logs() };
  }, load);
  await page.close();
  const { begin, reports, pageFrames, commits, startup } = logs;
  const frames = (reports.length ? reports.map(({ submitted, ms }) => ({ at: submitted, ms })) : pageFrames).filter(
    ({ at }) => at < begin + 2000,
  );
  return {
    startup,
    frames: frames.length,
    gaps: frames.slice(1).map(({ at }, index) => at - (frames[index]?.at ?? at)),
    drawMs: frames.map(({ ms }) => ms),
    commitMs: commits.map(({ ms }) => ms),
    commitBytes: commits.map(({ bytes }) => bytes),
    skipped: Math.max(0, ...reports.map(({ skipped }) => skipped)),
  };
}

const variants: Record<string, Options> = {
  page: { mode: 'page' },
  compositor: { mode: 'compositor' },
  'compositor, shared memory': { mode: 'compositor', transport: 'shared' },
  // WebKit gives workers fewer animation frames than the display shows.
  ...(browserName === 'webkit' ? { 'compositor, own timer': { mode: 'compositor', pace: 'timer' } } : {}),
};
const raw: ({ condition: string; variant: string } & Awaited<ReturnType<typeof motion>>)[] = [];
for (let repeat = 0; wants('motion') && repeat < Number(times); repeat++)
  for (const [condition, load] of Object.entries(loads)) {
    const names = Object.keys(variants);
    for (let index = 0; index < names.length; index++) {
      // Rotated, so that no variant always runs on the warmest machine.
      const variant = names[(index + repeat) % names.length] ?? '';
      const options = variants[variant];
      if (options) raw.push({ condition, variant, ...(await motion(options, load)) });
    }
  }
if (raw.length) {
  const motionRows = Object.keys(loads).flatMap((condition) =>
    Object.keys(variants).map((variant) => {
      const same = raw.filter((row) => row.condition === condition && row.variant === variant);
      return {
        condition,
        variant,
        frames: round(
          quantile(
            same.map(({ frames }) => frames),
            0.5,
          ),
        ),
        gap: spread(same.flatMap(({ gaps }) => gaps)),
        longestGapPerRun: same.map(({ gaps }) => round(Math.max(...gaps))),
        drawMs: spread(same.flatMap(({ drawMs }) => drawMs)),
        startup: round(
          quantile(
            same.map(({ startup }) => startup),
            0.5,
          ),
        ),
      };
    }),
  );

  console.table(
    motionRows.map(({ gap, drawMs, longestGapPerRun, ...row }) => ({
      ...row,
      'gap p50': gap.p50,
      'gap p95': gap.p95,
      'gap max': gap.max,
      'draw p50': drawMs.p50,
      'draw p95': drawMs.p95,
      longest: longestGapPerRun.join(' '),
    })),
  );
  Object.assign(report, {
    motion: motionRows,
    commits: {
      ms: spread(raw.flatMap(({ commitMs }) => commitMs)),
      bytes: spread(raw.flatMap(({ commitBytes }) => commitBytes)),
    },
    undrawnCommands: Math.max(...raw.map(({ skipped }) => skipped)),
  });
}

// ── Text fields: what is on screen, from recordings ────────────────────────

interface Seen {
  time: number;
  /** Canvas marker, then the element's marker, in CSS pixels. The first pair springs, the second scrolls. */
  spring?: number[];
  scroll?: number[];
}
/** Finds the two colors in each image, left and right of the middle. */
async function locate(page: Page, images: { time: number; url: string }[]): Promise<Seen[]> {
  return page.evaluate(
    async ({ list, size }) => {
      const canvas = new OffscreenCanvas(size.width, size.height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('No 2D context');
      const seen = [];
      for (const { time, url } of list) {
        const image = await createImageBitmap(await (await fetch(url)).blob());
        context.drawImage(image, 0, 0, size.width, size.height);
        const { data } = context.getImageData(0, 0, size.width, size.height);
        // Four markers: count and summed position.
        const sums = Array.from({ length: 4 }, () => [0, 0, 0]);
        for (let index = 0; index < data.length; index += 4) {
          const [r = 0, g = 0, b = 0] = data.subarray(index, index + 3);
          const canvasMarker = r > 170 && g < 140 && b > 170;
          const elementMarker = g > 170 && r < 150 && b < 150;
          if (!canvasMarker && !elementMarker) continue;
          const pixel = index / 4;
          const x = pixel % size.width;
          const sum = sums[(x < 500 ? 2 : 0) + (elementMarker ? 1 : 0)];
          if (!sum) continue;
          sum[0] = (sum[0] ?? 0) + 1;
          sum[1] = (sum[1] ?? 0) + x;
          sum[2] = (sum[2] ?? 0) + Math.floor(pixel / size.width);
        }
        const pair = (from: number) => {
          const found = sums.slice(from, from + 2).map(([count = 0, x = 0, y = 0]) =>
            // A marker cut by an edge has no meaningful center.
            count > 200 && count < 320 ? [x / count, y / count] : [],
          );
          return found.every((point) => point.length) ? found.flat() : undefined;
        };
        const [spring, scroll] = [pair(0), pair(2)];
        seen.push({ time, ...(spring ? { spring } : {}), ...(scroll ? { scroll } : {}) });
      }
      return seen;
    },
    { list: images, size: viewport },
  );
}

/** Starts the spring and a slow coast, then keeps the page busy for all of the motion. */
async function act(page: Page, blockedFor: number) {
  await page.evaluate((ms) => {
    const { prototype } = window;
    prototype.toggle();
    prototype.fling(480);
    if (ms) prototype.load(80, ms);
  }, blockedFor);
}
function drift(seen: Seen[], which: 'spring' | 'scroll') {
  const points = seen.flatMap(({ time, [which]: point }) => (point ? [{ time, point }] : []));
  const away = ({ point: [x = 0, y = 0, u = 0, v = 0] }: { point: number[] }) => Math.hypot(u - x - 16, v - y);
  const position = ({ point }: { point: number[] }) => `${Math.round(point[0] ?? 0)},${Math.round(point[1] ?? 0)}`;
  // Only recorded images in which the canvas moved: a field at rest is always in place.
  const moving = points.filter((point, index) => {
    const previous = points[index - 1];
    return previous && position(previous) !== position(point);
  });
  return {
    positions: new Set(points.map(position)).size,
    apart: moving.length ? spread(moving.map(away)) : undefined,
    exact: moving.filter((point) => away(point) < 1).length,
    atRest: round(away(points.at(-1) ?? { point: [] })),
  };
}
async function screencast(page: Page, action: () => Promise<unknown>, ms: number) {
  const session = await page.context().newCDPSession(page);
  const images: { time: number; url: string }[] = [];
  session.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    images.push({ time: (metadata.timestamp ?? 0) * 1000, url: `data:image/jpeg;base64,${data}` });
    session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await session.send('Page.startScreencast', { format: 'jpeg', quality: 95, everyNthFrame: 1 });
  await page.waitForTimeout(100);
  await action();
  await page.waitForTimeout(ms);
  await session.send('Page.stopScreencast');
  return images;
}
/** Playwright's own 25-per-second video of WebKit, read back in Chromium. Its images are less sharp. */
async function video(options: Options, blockedFor: number) {
  const dir = mkdtempSync(join(tmpdir(), 'compositor-'));
  const page = await visit(options, { recordVideo: { dir, size: viewport } });
  await act(page, blockedFor);
  await page.waitForTimeout(2200);
  await page.close();
  const path = await page.video()?.path();
  if (!path) throw new Error('No video');
  const reader = await (await chromium.launch({ channel: 'chrome' })).newPage({ viewport });
  await reader.goto(`${origin}/tiles.html`);
  const images = await reader.evaluate(
    async (data) => {
      const player = document.createElement('video');
      player.muted = true;
      player.src = URL.createObjectURL(await (await fetch(data)).blob());
      await new Promise((done) => (player.onloadeddata = done));
      const canvas = document.createElement('canvas');
      canvas.width = player.videoWidth;
      canvas.height = player.videoHeight;
      const found = [];
      for (let time = 0.02; time < Math.min(8, player.duration || 8); time += 0.04) {
        player.currentTime = time;
        await new Promise((done) => (player.onseeked = done));
        canvas.getContext('2d')?.drawImage(player, 0, 0);
        found.push({ time: time * 1000, url: canvas.toDataURL('image/png') });
      }
      return found;
    },
    `data:video/webm;base64,${readFileSync(path).toString('base64')}`,
  );
  const seen = await locate(reader, images);
  await reader.context().browser()?.close();
  return { images, seen };
}
async function recorded(options: Options, blockedFor: number) {
  if (!chromiumBased) return video(options, blockedFor);
  const page = await visit(options);
  const images = await screencast(page, () => act(page, blockedFor), 2200);
  const seen = await locate(page, images);
  await page.close();
  return { images, seen };
}
async function sync(options: Options, blockedFor: number) {
  const { images, seen } = await recorded(options, blockedFor);
  return {
    images: images.length,
    spring: drift(seen, 'spring'),
    // The list has no surface of its own in the prototype. The browser's scroller below covers that case.
    ...(options.follow === 'together' ? {} : { scroll: drift(seen, 'scroll') }),
  };
}
const fields = [];
if (engine !== firefox && wants('fields'))
  for (let repeat = 0; repeat < Number(times); repeat++)
    for (const follow of ['report', 'mirror', 'animation', 'together'] as const)
      for (const [condition, blockedFor] of Object.entries({ quiet: 0, 'page blocked for all of the motion': 1600 })) {
        const row = { follow, condition, ...(await sync({ mode: 'compositor', follow }, blockedFor)) };
        fields.push(row);
        console.log(JSON.stringify(row));
      }

if (fields.length) report.textFields = fields;

// ── Editing and accessibility ──────────────────────────────────────────────

async function editing(mode: Options['mode']) {
  const page = await visit({ mode });
  const field = page.getByRole('textbox', { name: 'Name' });
  await field.click();
  await page.evaluate(() => window.prototype.clear());
  await page.keyboard.type('moving', { delay: 40 });
  // The caret, selection and focus belong to the element, so motion under it must not disturb them.
  await page.keyboard.press('ArrowLeft');
  await page.evaluate(() => window.prototype.toggle());
  await page.keyboard.type('XYZ', { delay: 60 });
  const during = await page.evaluate(() => {
    const { input } = window.prototype.editors.moving;
    return { value: input.value, caret: input.selectionStart, focused: document.activeElement === input };
  });
  // Keys pressed while the page is blocked.
  await page.evaluate(() => window.prototype.load(0, 600));
  await page.waitForTimeout(100);
  await page.keyboard.type('123');
  await page.waitForTimeout(900);
  const { edits, commits, reports, pageFrames, value } = await page.evaluate(() => ({
    ...window.prototype.logs(),
    value: window.prototype.editors.moving.input.value,
  }));
  let composed: string | undefined;
  if (chromiumBased) {
    const session = await page.context().newCDPSession(page);
    await page.keyboard.press('End');
    await page.evaluate(() => window.prototype.toggle());
    await session.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
    await page.waitForTimeout(100);
    await session.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
    await page.waitForTimeout(100);
    await session.send('Input.insertText', { text: '日本' });
    composed = await field.inputValue();
  }
  await page.close();
  const quick = edits.slice(0, 9);
  return {
    ...during,
    afterBlockedTyping: value,
    ...(composed === undefined ? {} : { composed }),
    keyToElement: spread(quick.map(({ pressed, edited }) => edited - pressed)),
    // What the canvas shows of an edit, here a character count, needs a commit and a compositor frame.
    keyToCanvas: spread(
      quick.flatMap(({ pressed, edited }) => {
        if (mode === 'page') {
          const frame = pageFrames.find(({ at }) => at > edited);
          return frame ? [frame.at - pressed] : [];
        }
        const commit = commits.find(({ at }) => at > edited);
        const report = commit && reports.find(({ submitted }) => submitted > commit.at);
        return report ? [report.submitted - pressed] : [];
      }),
    ),
  };
}
async function accessibility() {
  const read = async (mode: Options['mode']) => {
    const page = await visit({ mode });
    await page.evaluate(() => window.prototype.fling(4000));
    await page.waitForTimeout(5000);
    const row = page.getByText('Row 50,');
    const result = {
      nodes: await page.evaluate(() => window.prototype.semantics()),
      tree: await page.locator('body').ariaSnapshot(),
      row: await row.boundingBox(),
    };
    await page.close();
    return result;
  };
  const [today, compositor] = [await read('page'), await read('compositor')];
  return {
    nodes: [today.nodes, compositor.nodes],
    sameTree: today.tree === compositor.tree,
    row50: [today.row, compositor.row],
  };
}
// ── The browser's own scrolling over tiles the worker drew ─────────────────

/**
 * A smooth scroll that starts just before the page blocks. Wheel events sent by the DevTools protocol wait
 * for the page's thread even over a plain scroller, unlike a person's, so they cannot be used here.
 */
async function nativeScroll(count: number, blockedFor: number) {
  const page = await browser.newPage({ viewport });
  await page.goto(`${origin}/tiles.html`);
  await page.evaluate(async (tiles) => {
    await window.openTiles(300, tiles);
  }, count);
  const images = await screencast(
    page,
    () =>
      page.evaluate((ms) => {
        document.querySelector('div')?.scrollBy({ top: 1800, behavior: 'smooth' });
        if (ms)
          setTimeout(() => {
            const end = performance.now() + ms;
            while (performance.now() < end);
          }, 40);
      }, blockedFor),
    1500,
  );
  const states = await page.evaluate(async (list) => {
    const context = new OffscreenCanvas(1000, 700).getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('No 2D context');
    const found = [];
    for (const { time, url } of list) {
      context.drawImage(await createImageBitmap(await (await fetch(url)).blob()), 0, 0, 1000, 700);
      // One column of the viewport: its bare background is red, and each row has its own gray.
      const { data } = context.getImageData(435, 0, 1, 600);
      let bare = 0;
      let position: number | undefined;
      for (let y = 0; y < 600; y++) {
        const [r = 0, g = 0] = data.subarray(y * 4, y * 4 + 2);
        if (r > 170 && g < 80) bare++;
        const next = data[(y + 3) * 4] ?? 0;
        // The first edge between neighboring rows, seen a few pixels apart because of compression.
        if (position === undefined && Math.round(next / 3) - Math.round(r / 3) === 1 && Math.abs(r - g) < 6)
          position = Math.round(next / 3) * 44 - y - 2;
      }
      found.push({ time, bare, position });
    }
    return found;
  }, images);
  const beside = drift(await locate(page, images), 'scroll');
  const top = await page.evaluate(() => document.querySelector('div')?.scrollTop);
  await page.close();
  const positions = states.flatMap(({ time, position }) => (position === undefined ? [] : [{ time, position }]));
  const changes = positions.filter(({ position }, index) => position !== positions[index - 1]?.position).slice(1);
  const start = changes[0]?.time ?? 0;
  const during = blockedFor ? changes.filter(({ time }) => time < start + blockedFor - 100) : changes;
  const moved = states.filter(({ time }) => time >= start);
  const bareAt = moved.find(({ bare }) => bare > 6);
  return {
    tiles: count,
    megabytes: round((count * 460 * 2 * 300 * 2 * 4) / 2 ** 20),
    blockedFor,
    positionsShown: during.length,
    gap: spread(during.slice(1).map(({ time }, index) => time - (during[index]?.time ?? time))),
    scrolled: top,
    firstBareAfterMs: bareAt ? round(bareAt.time - start) : undefined,
    worstBarePixels: Math.max(...moved.map(({ bare }) => bare)),
    fieldApart: beside.apart,
  };
}
// ── The same picture, and the native host ──────────────────────────────────

const moments = [0, 120, 400, 900];
const folder = join(out, 'native');
mkdirSync(folder, { recursive: true });
/** Counts color channels that differ by more than one step, and the largest difference. */
function difference(a: Uint8Array, b: Uint8Array, ignore: (pixel: number) => boolean = () => false) {
  let channels = 0;
  let largest = 0;
  // Where, in CSS pixels from the top left: left, top, right, bottom.
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  a.forEach((value, index) => {
    const by = Math.abs(value - (b[index] ?? 0));
    if (by <= 1 || ignore(index >> 2)) return;
    channels++;
    largest = Math.max(largest, by);
    const [x, y] = [((index >> 2) % 2000) / 2, 700 - Math.floor((index >> 2) / 2000) / 2];
    const [left = 0, top = 0, right = 0, bottom = 0] = box;
    box.splice(0, 4, Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y));
  });
  return { channels, largest, of: a.length, ...(channels ? { box } : {}) };
}
const decode = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));
async function capture(mode: Options['mode'], motionAt?: number[]) {
  const page = await visit({ mode });
  const result = await page.evaluate(async (list) => {
    const { prototype } = window;
    const encode = async (pixels: Uint8Array) => {
      const url = await new Promise<string>((done) => {
        const reader = new FileReader();
        reader.onload = () => done(String(reader.result));
        reader.readAsDataURL(new Blob([pixels.slice()]));
      });
      return url.slice(url.indexOf(',') + 1);
    };
    const frame = prototype.record();
    const images = [];
    if (!list) images.push(await encode(await prototype.capture(0)));
    else {
      prototype.toggle();
      prototype.fling(4000);
      while (!prototype.started()[0]) await new Promise((done) => setTimeout(done, 1));
      const [started, flung] = prototype.started();
      for (const moment of list) images.push(await encode(await prototype.capture(started + moment)));
      return {
        images,
        frame: { ...frame, commands: await encode(new Uint8Array(frame.commands.buffer)) },
        springs: prototype.springs(),
        delay: flung - started,
      };
    }
    return { images, frame: undefined, springs: [], delay: 0 };
  }, motionAt);
  await page.close();
  return result;
}
async function comparePictures() {
  const [todayPicture] = (await capture('page')).images;
  const [compositorPicture] = (await capture('compositor')).images;
  // Today's scroller draws a scrollbar. The prototype's does not.
  const inScrollbar = (pixel: number) => pixel % 2000 >= 930 && pixel % 2000 < 960;
  const pictures: Record<string, unknown> = {
    compositorAgainstToday: difference(decode(todayPicture ?? ''), decode(compositorPicture ?? ''), inScrollbar),
  };
  const moved = await capture('compositor', moments);
  let host: unknown;
  if (process.env.EGL && moved.frame) {
    writeFileSync(join(folder, 'frame.bin'), decode(moved.frame.commands));
    for (const name of ['vertex.glsl', 'fragment.glsl']) copyFileSync(join(out, name), join(folder, name));
    const page = await browser.newPage();
    await page.goto(`${origin}/`);
    const atlas = readFileSync(resolve(import.meta.dirname, '../../../../assets/default-font.png')).toString('base64');
    const texels = await page.evaluate(async (data) => {
      const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
      const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      // A framebuffer read keeps straight color, which a 2D canvas would not.
      const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
      if (!gl) throw new Error('No WebGL 2');
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture,
        0,
      );
      const pixels = new Uint8Array(bitmap.width * bitmap.height * 4);
      gl.readPixels(0, 0, bitmap.width, bitmap.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return Array.from(pixels);
    }, atlas);
    await page.close();
    writeFileSync(join(folder, 'atlas.rgba'), new Uint8Array(texels));
    const { frame, springs } = moved;
    writeFileSync(
      join(folder, 'script.txt'),
      [
        'size 2000 1400',
        `region ${frame.list} ${frame.limit}`,
        ...springs.map(({ layer, property, from, target, response = 0, damping }) =>
          ['spring', layer, property, from, target, response, damping].join(' '),
        ),
        `fling ${frame.list} 8000 ${moved.delay}`,
        ...moments.map((moment) => `moment ${moment}`),
        '',
      ].join('\n'),
    );
    const libraries = [process.env.EGL, ...(process.env.GLES ? [process.env.GLES] : [])];
    host = JSON.parse(execFileSync(buildNative(), [folder, ...libraries], { encoding: 'utf8' }));
    console.log(JSON.stringify(host));
    pictures.nativeAgainstBrowser = moments.map((_, index) =>
      difference(decode(moved.images[index] ?? ''), new Uint8Array(readFileSync(join(folder, `native-${index}.rgba`)))),
    );
  }
  return { pictures, nativeHost: host };
}

const size = (file: string) => {
  const bytes = readFileSync(file);
  return { bytes: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length };
};
if (wants('rest')) {
  const editingResults = { today: await editing('page'), compositor: await editing('compositor') };
  console.log(JSON.stringify(editingResults));
  const tree = await accessibility();
  console.log(JSON.stringify(tree));
  const scrolling = [];
  if (chromiumBased)
    for (const [count, blockedFor] of [
      [6, 0],
      [6, 1000],
      [12, 1000],
    ] as const) {
      scrolling.push(await nativeScroll(count, blockedFor));
      console.log(JSON.stringify(scrolling.at(-1)));
    }
  const { pictures, nativeHost } = await comparePictures();
  console.log(JSON.stringify(pictures));
  Object.assign(report, {
    editing: editingResults,
    accessibility: tree,
    nativeScrolling: scrolling,
    pictures,
    nativeHost,
    sizes: {
      wasm: size(wasm),
      ...Object.fromEntries(
        readdirSync(join(site, 'assets'))
          .filter((name) => /^worker.*js$/.test(name))
          .map((name) => [name.replace(/-[^-]*(\.js)$/, '$1'), size(join(site, 'assets', name))]),
      ),
    },
  });
}
if (output) {
  mkdirSync(resolve(output, '..'), { recursive: true });
  const earlier: unknown = existsSync(output) ? JSON.parse(readFileSync(output, 'utf8')) : {};
  const environment = {
    browser: `${browserName} ${version}`,
    headless: true,
    cpu: cpus()[0]?.model,
    cores: cpus().length,
    os: `${platform()} ${release()}`,
  };
  const all = Object.assign({}, earlier, { recordedAt: new Date().toISOString(), environment }, report);
  writeFileSync(output, `${JSON.stringify(all, null, 2)}\n`);
}
await browser.close();
close();
