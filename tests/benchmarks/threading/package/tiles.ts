// Records a smooth scroll over tiles of the worker, with a page that is blocked for a second: how long the
// browser shows content before it meets a gap, and how far fields and pixels are apart.
// An operator runs it by hand; CI does not.
//
//   node tests/benchmarks/threading/package/tiles.ts [chrome|chromium|webkit] [output.json] [repeats]
import { writeFileSync } from 'node:fs';
import { quantile, recorder, type Picture } from './record.ts';

const [browserName = 'chrome', output, times = '3'] = process.argv.slice(2);
const viewport = { width: 1000, height: 700 };
const { reader, record, version, close } = await recorder(browserName, 'tiles.html', viewport);
const MB = 1024 * 1024;
const cases = [
  { name: 'phone', width: 390, height: 700, scale: 3, budget: 16 * MB },
  { name: 'laptop', width: 900, height: 600, scale: 2, budget: 16 * MB },
  { name: 'laptop, 32 MB', width: 900, height: 600, scale: 2, budget: 32 * MB },
];

/** Reads one column through the squares and one through the fields. */
const look = (images: Picture[], height: number) =>
  reader.evaluate(
    async ({ images, size, height }) => {
      const canvas = new OffscreenCanvas(size.width, size.height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('No 2D context');
      const seen = [];
      for (const { time, url } of images) {
        context.drawImage(await createImageBitmap(await (await fetch(url)).blob()), 0, 0, size.width, size.height);
        if ((context.getImageData(size.width - 20, 20, 1, 1).data[0] ?? 0) < 200) continue;
        const starts = (x: number, is: (r: number, g: number, b: number) => boolean) => {
          const { data } = context.getImageData(x, 0, 1, height);
          const found: number[] = [];
          let count = 0;
          let before = true;
          for (let y = 0; y < height; y++) {
            const [r = 0, g = 0, b = 0] = data.subarray(y * 4, y * 4 + 3);
            const now = is(r, g, b);
            if (now) count++;
            if (now && !before) found.push(y);
            before = now;
          }
          return { found, count };
        };
        const marks = starts(20, (r, g, b) => r > 128 && g < 100 && b > 128).found;
        const fields = starts(60, (r, g, b) => g > 128 && r < 128 && b < 128).found;
        const gap = starts(4, (r, g, b) => r > 128 && g < 80 && b < 80).count;
        // Rows are 80 pixels high, so a field further than half of that is not the one of this square.
        const nearest = marks.map((y) => Math.min(...fields.map((other) => Math.abs(other - y))));
        const near = nearest.filter((distance) => distance <= 40);
        const alone = nearest.length - near.length;
        seen.push({ time, top: marks[0] ?? fields[0], gap: gap / height, alone, apart: Math.max(0, ...near) });
      }
      return seen;
    },
    { images, size: viewport, height },
  );

const rows = [];
for (let repeat = 0; repeat < Number(times); repeat++)
  for (const { name, width, height, scale, budget } of cases)
    for (const last of ['up', 'down'])
      for (const blocked of [false, true]) {
        let scroll: { tiles: number; rasterBytes: number } | undefined;
        const images = await record({
          path: `tiles.html?width=${width}&height=${height}&budget=${budget}`,
          context: { deviceScaleFactor: scale },
          async open(page) {
            await page.waitForFunction(() => 'listing' in window);
            const info = await page.evaluate(() => window.listing.info);
            if (info?.backend !== 'compositor') throw new Error(JSON.stringify(info));
            await page.evaluate(() => window.listing.tick());
            await page.waitForTimeout(600);
            // Most of what is ready is where the region last went: behind this scroll, or ahead of it.
            await page.evaluate((top) => window.listing.go(top, 0), 3000);
            await page.waitForTimeout(1500);
            if (last === 'down') return;
            await page.evaluate((top) => window.listing.go(top, 0), 2990);
            await page.waitForTimeout(600);
          },
          async act(page) {
            scroll = await page.evaluate(() => window.listing.tiles());
            await page.evaluate(() => window.listing.start());
            await page.waitForTimeout(200);
            await page.evaluate(([top, block]) => window.listing.go(top, block), [4800, blocked ? 1000 : 0] as const);
            await page.waitForTimeout(1800);
          },
        });
        const seen = await look(images, height);
        const moving = seen.filter(({ top }, i) => i > 0 && top !== seen[i - 1]?.top);
        const start = moving[0]?.time ?? 0;
        const gaps = moving.filter(({ gap }) => gap > 0.01);
        rows.push({
          name,
          last,
          page: blocked ? 'blocked' : 'free',
          tiles: scroll?.tiles,
          MB: Math.round((scroll?.rasterBytes ?? 0) / MB),
          images: moving.length,
          longest: Math.round(Math.max(...moving.slice(1).map(({ time }, i) => time - (moving[i]?.time ?? 0)))),
          /** Milliseconds after the scroll began. */
          firstGap: gaps[0] && Math.round(gaps[0].time - start),
          gaps: gaps.length,
          widest: Math.round(Math.max(0, ...gaps.map(({ gap }) => gap)) * 100),
          /** Pictures with a square that has no field. */
          alone: moving.filter(({ alone }) => alone > 0).length,
          apartP95: quantile(
            moving.map(({ apart }) => apart),
            0.95,
          ),
          apartMax: quantile(
            moving.map(({ apart }) => apart),
            1,
          ),
        });
      }
console.table(rows);
if (output) writeFileSync(output, `${JSON.stringify({ browser: version, rows }, null, 2)}\n`);
await close();
