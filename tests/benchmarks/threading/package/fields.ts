// Records how far a text field and the pixels beside it are apart while the worker moves their layer.
// An operator runs it by hand; CI does not.
//
//   node tests/benchmarks/threading/package/fields.ts [chrome|chromium|webkit] [output.json] [repeats]
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, type Page } from '@playwright/test';
import { buildPage, serve } from '../serve.ts';

const [browserName = 'chrome', output, times = '3'] = process.argv.slice(2);
const engine = { chrome: chromium, chromium, webkit }[browserName];
if (!engine) throw new Error('Expected chrome, chromium or webkit');
const channel = browserName === 'chrome' ? { channel: 'chrome' } : {};
const site = mkdtempSync(join(tmpdir(), 'ludic-fields-'));
await buildPage(import.meta.dirname, site, ['fields.html']);
const { origin, close } = await serve(site);
const browser = await engine.launch(channel);
const viewport = { width: 1000, height: 700 };
const reader = await (browserName === 'webkit' ? await chromium.launch() : browser).newPage({ viewport });
await reader.goto('about:blank');

interface Seen {
  time: number;
  /** The square's left and right edge, the field's left edge, and the panel's blue beside them. */
  left?: number;
  right?: number;
  field?: number;
  blue?: number;
}
/** Reads the row through the middle of the square and the field. */
const look = (images: { time: number; url: string }[]) =>
  reader.evaluate(
    async ({ list, size }) => {
      const canvas = new OffscreenCanvas(size.width, size.height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('No 2D context');
      const seen: Seen[] = [];
      for (const { time, url } of list) {
        const image = await createImageBitmap(await (await fetch(url)).blob());
        context.drawImage(image, 0, 0, size.width, size.height);
        const { data } = context.getImageData(0, 100, size.width, 1);
        const at: Seen = { time };
        for (let x = 0; x < size.width; x++) {
          const [r = 0, g = 0, b = 0] = data.subarray(x * 4, x * 4 + 3);
          if (r > 128 && g < 100 && b > 128) {
            at.left ??= x;
            at.right = x + 1;
          } else if (g > 128 && r < 128 && b < 128) at.field ??= x;
        }
        if (at.left !== undefined) at.blue = data[(at.left - 20) * 4 + 2] ?? 0;
        seen.push(at);
      }
      return seen;
    },
    { list: images, size: viewport },
  );

async function visit(options = {}) {
  const page = await browser.newPage({ viewport, ...options });
  page.on('pageerror', (error) => console.error(error));
  await page.goto(`${origin}/fields.html`);
  await page.waitForFunction(() => 'motion' in window);
  const info = await page.evaluate(() => window.motion.info);
  if (info?.backend !== 'compositor') throw new Error(JSON.stringify(info));
  await page.evaluate(() => window.motion.tick());
  await page.waitForTimeout(400);
  return page;
}
/** Out, back before it arrives, and out again. A busy page is busy for most of each way. */
async function act(page: Page, blocked: boolean) {
  for (const [x, ms] of [
    [550, 350],
    [0, 350],
    [550, 1900],
  ] as const) {
    await page.evaluate(
      ([x, block]) => {
        window.motion.go(x);
        if (block) window.motion.block(50, block);
      },
      [x, blocked ? ms - 100 : 0] as const,
    );
    await page.waitForTimeout(ms);
  }
}
async function screencast(blocked: boolean) {
  const page = await visit();
  const session = await page.context().newCDPSession(page);
  const images: { time: number; url: string }[] = [];
  session.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    images.push({ time: (metadata.timestamp ?? 0) * 1000, url: `data:image/jpeg;base64,${data}` });
    session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await session.send('Page.startScreencast', { format: 'jpeg', quality: 95, everyNthFrame: 1 });
  await page.waitForTimeout(100);
  await act(page, blocked);
  await session.send('Page.stopScreencast');
  await page.close();
  return look(images);
}
/** Playwright's own video of WebKit has 25 images a second. */
async function video(blocked: boolean) {
  const page = await visit({ recordVideo: { dir: mkdtempSync(join(tmpdir(), 'ludic-fields-')), size: viewport } });
  await act(page, blocked);
  await page.close();
  const path = await page.video()?.path();
  if (!path) throw new Error('No video');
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
      for (let time = 0.02; time < player.duration; time += 0.04) {
        player.currentTime = time;
        await new Promise((done) => (player.onseeked = done));
        canvas.getContext('2d')?.drawImage(player, 0, 0);
        found.push({ time: time * 1000, url: canvas.toDataURL('image/png') });
      }
      return found;
    },
    `data:video/webm;base64,${readFileSync(path).toString('base64')}`,
  );
  return look(images);
}

const round = (value: number) => Number(value.toFixed(2));
const quantile = (values: number[], q: number) =>
  round(values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))] ?? NaN);
const rows = [];
for (let repeat = 0; repeat < Number(times); repeat++)
  for (const blocked of [false, true]) {
    const seen = await (browserName === 'webkit' ? video : screencast)(blocked);
    // Before the page has drawn anything, and after the recording's page went away.
    const first = seen.findIndex(({ left }) => left !== undefined);
    const last = seen.findLastIndex(({ left }) => left !== undefined);
    const shown = seen.slice(first, last + 1);
    const moving = shown.filter(({ left }, i) => left !== shown[i - 1]?.left && i > 0);
    const apart = moving.map(({ right = NaN, field = NaN }) => Math.abs(field - right));
    const blues = shown.map(({ blue = 0 }) => blue);
    const rest = blues[0] ?? 0;
    rows.push({
      page: blocked ? 'blocked' : 'free',
      images: shown.length,
      moving: moving.length,
      apartP95: quantile(apart.filter(Number.isFinite), 0.95),
      apartMax: quantile(apart.filter(Number.isFinite), 1),
      /** When they were more than two pixels apart. */
      apartAt: moving
        .map(({ time, right = NaN, field = NaN }) => [time - (shown[0]?.time ?? 0), field - right] as const)
        .filter(([, distance]) => Math.abs(distance) > 2)
        .map(([time, distance]) => `${Math.round(time)}:${distance}`)
        .join(' '),
      /** Images without the square or the field. */
      missing: shown.filter(({ left, field }) => left === undefined || field === undefined).length,
      missingAt: shown
        .filter(({ left, field }) => left === undefined || field === undefined)
        .map(({ time, left }) => `${Math.round(time - (shown[0]?.time ?? 0))}${left === undefined ? 's' : 'f'}`)
        .join(' '),
      /** Images in which the panel is drawn twice, or not at all. */
      uneven: blues.filter((blue) => Math.abs(blue - rest) > 24).length,
      longestJump: round(
        Math.max(...moving.slice(1).map(({ left = NaN }, i) => Math.abs(left - (moving[i]?.left ?? NaN)) || 0)),
      ),
    });
  }
console.table(rows);
if (output)
  writeFileSync(output, `${JSON.stringify({ browser: `${browserName} ${browser.version()}`, rows }, null, 2)}\n`);
await reader.context().browser()?.close();
await browser.close();
close();
