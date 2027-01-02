// Records how far a text field and the pixels beside it are apart while the worker moves their layer.
// An operator runs it by hand; CI does not.
//
//   node tests/benchmarks/threading/package/fields.ts [chrome|chromium|webkit] [output.json] [repeats]
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { quantile, recorder, round, type Picture } from './record.ts';

const [browserName = 'chrome', output, times = '3'] = process.argv.slice(2);
const viewport = { width: 1000, height: 700 };
const { reader, record, version, close } = await recorder(browserName, 'fields.html', viewport);

interface Seen {
  time: number;
  /** The square's left and right edge, the field's left edge, and the panel's blue beside them. */
  left?: number;
  right?: number;
  field?: number;
  blue?: number;
}
/** Reads the row through the middle of the square and the field. */
const look = (images: Picture[]) =>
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

async function open(page: Page) {
  await page.waitForFunction(() => 'motion' in window);
  const info = await page.evaluate(() => window.motion.info);
  if (info?.backend !== 'compositor') throw new Error(JSON.stringify(info));
  await page.evaluate(() => window.motion.tick());
  await page.waitForTimeout(400);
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
const rows = [];
for (let repeat = 0; repeat < Number(times); repeat++)
  for (const blocked of [false, true]) {
    const seen = await look(await record({ path: 'fields.html', open, act: (page) => act(page, blocked) }));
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
if (output) writeFileSync(output, `${JSON.stringify({ browser: version, rows }, null, 2)}\n`);
await close();
