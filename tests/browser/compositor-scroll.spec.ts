import { expect, test, type Page } from '@playwright/test';
import { present } from '../../src/present.ts';
import { decodeScreenshot } from './rendered-pixels.ts';

async function open(page: Page) {
  await page.goto('/tests/browser/compositor-scroll/');
  await page.waitForFunction(() => 'list' in window);
  const info = await page.evaluate(() => window.list.info());
  if (!info) throw new Error('No renderer');
  test.skip(info.skipped.includes('compositor:no-webgl2'), 'This browser draws no WebGL 2 in a worker');
  expect(info.backend).toBe('compositor');
  await expect.poll(() => offsetShown(page)).toBe(0);
  await watch(page);
  // A software graphics driver stops for 200 ms or more in the first coast of a page. A real one does not.
  await page.evaluate(async () => {
    window.list.fling(2000);
    await window.list.frames(40);
    window.list.touch();
    window.list.lift();
    window.list.wheel(-20, 2);
  });
  await expect.poll(() => offset(page)).toBe(0);
  await expect.poll(() => offsetShown(page)).toBe(0);
  await present(page.workers()[0], 'worker').evaluate(() => {
    const drawn = Reflect.get(self, 'drawn') as Drawn[];
    drawn.length = 0;
  });
  await page.evaluate(() => {
    window.list.log.length = 0;
  });
}
const offset = (page: Page) => page.evaluate(() => window.list.offset());
/** The offset that the colors of the rows show, or undefined where they are not in order. */
async function offsetShown(page: Page) {
  const { width, pixels, channels } = decodeScreenshot(
    await page.screenshot({ clip: { x: 150, y: 20, width: 4, height: 200 }, scale: 'css' }),
  );
  const rows = Array.from({ length: 200 }, (_, y) => {
    const at = y * width * channels;
    return Math.round((pixels[at + 1] ?? NaN) / 8) + 32 * Math.round((pixels[at + 2] ?? NaN) / 8);
  });
  // A pixel that two rows share can show a little of what is behind them.
  const edge = rows.findIndex((row, y) => y > 0 && row === rows[y + 1] && row === (rows[y - 2] ?? NaN) + 1);
  const shown = (rows[edge] ?? NaN) * 40 - edge;
  return rows.every((row, y) => (shown + y + 2) % 40 < 4 || row === Math.floor((shown + y) / 40)) ? shown : undefined;
}
/** How far what shows is from what the page says. */
const apart = async (page: Page) => Math.abs(((await offsetShown(page)) ?? NaN) - (await offset(page)));
type Drawn = { time: number; offset: number };
/** Records the offset of every picture that the worker draws, with the time on the page's clock. */
async function watch(page: Page) {
  await present(page.workers()[0], 'worker').evaluate(() => {
    const drawn: { time: number; offset: number }[] = [];
    Object.assign(self, { drawn });
    const column = new Uint8Array(4 * 400);
    const { clear, drawElements } = WebGL2RenderingContext.prototype;
    let fresh = true;
    WebGL2RenderingContext.prototype.clear = function (mask) {
      fresh = true;
      clear.call(this, mask);
    };
    WebGL2RenderingContext.prototype.drawElements = function (...call) {
      drawElements.apply(this, call);
      const ratio = this.drawingBufferHeight / 240;
      const height = Math.round(80 * ratio);
      const bottom = this.drawingBufferHeight - Math.round(100 * ratio) - height;
      this.readPixels(Math.round(150 * ratio), bottom, 1, height, this.RGBA, this.UNSIGNED_BYTE, column);
      // From the region's middle down to the next row.
      const row = (y: number) => {
        const at = (height - 1 - y) * 4;
        return Math.round((column[at + 1] ?? 0) / 8) + 32 * Math.round((column[at + 2] ?? 0) / 8);
      };
      // A pixel that two rows share can show a little of what is behind them.
      let y = 2;
      while (y < height && (row(y) !== row(y + 1) || row(y) !== row(y - 2) + 1)) y++;
      const time = performance.now() + performance.timeOrigin;
      const offset = column[0] === 0x80 && y < height - 1 ? row(y) * 40 - y / ratio - 80 : NaN;
      // The last call of a picture has all of it.
      if (!fresh) drawn.pop();
      fresh = false;
      drawn.push({ time, offset });
    };
  });
}
const drawn = (page: Page) =>
  present(page.workers()[0], 'worker').evaluate(() => {
    const drawn = Reflect.get(self, 'drawn') as Drawn[];
    return drawn;
  });

for (const [name, start, distance] of [
  ['a coast', 'fling', 1000],
  ['a smooth step', 'step', 400],
] as const)
  test(`${name} goes on while the page is blocked`, async ({ page }) => {
    await open(page);
    const [from, to, before] = await page.evaluate(async (start) => {
      if (start === 'fling') window.list.fling(2000);
      else window.list.wheel(2, 2);
      await window.list.frames(3);
      const before = window.list.offset();
      const from = performance.now();
      window.list.block(600);
      return [from + performance.timeOrigin, performance.now() + performance.timeOrigin, before] as const;
    }, start);
    const during = (await drawn(page)).filter(
      ({ time, offset }) => time > from + 30 && time < to && !Number.isNaN(offset),
    );
    const offsets = during.map(({ offset }) => offset);
    expect(new Set(offsets).size).toBeGreaterThan(8);
    expect(Math.max(...offsets)).toBeGreaterThan(before + 100);
    offsets.reduce((a, b) => {
      expect(b).toBeGreaterThanOrEqual(a - 2);
      return b;
    }, -Infinity);
    // It comes to rest where the page says, and nothing jumps when the page takes over.
    await expect.poll(() => apart(page), { timeout: 8000 }).toBeLessThan(2);
    const all = (await drawn(page)).map(({ offset }) => offset).filter((offset) => !Number.isNaN(offset));
    all.reduce((a, b) => {
      expect(b).toBeGreaterThanOrEqual(a - 2);
      return b;
    }, -Infinity);
    expect(await offset(page)).toBeGreaterThan(distance * 0.8);
    expect(await page.evaluate(() => window.list.log)).toEqual([]);
  });

for (const [place, y] of [
  ['on it', 100],
  // Below the region, which is 200 pixels high.
  ['elsewhere', 230],
] as const)
  test(`a finger ${place} stops a coast where the worker shows it`, async ({ page }) => {
    await open(page);
    const [time, before, stopped] = await page.evaluate(async (y) => {
      window.list.fling(2000);
      await window.list.frames(3);
      const before = window.list.offset();
      window.list.block(300);
      const time = performance.now() + performance.timeOrigin;
      window.list.touch(y);
      window.list.lift(y);
      await window.list.frames(3);
      return [time, before, window.list.offset()] as const;
    }, y);
    const shown = (await drawn(page)).filter((picture) => picture.time <= time && !Number.isNaN(picture.offset)).at(-1);
    // The page's own last frame is from before the block.
    expect(stopped).toBeGreaterThan(before + 200);
    expect(stopped).toBeGreaterThan(present(shown, 'picture').offset - 2);
    await expect.poll(() => apart(page)).toBeLessThan(2);
    expect(Math.abs((await offset(page)) - stopped)).toBeLessThan(0.5);
    // The press is for the row that the finger saw, 80 pixels below the region's top.
    const row = Math.floor((stopped + 80) / 40);
    expect(await page.evaluate(() => window.list.log)).toEqual(place === 'on it' ? [`press ${row}`] : []);
  });

test('rows answer where they are after a scroll, and regions with text fields stay on the page', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.list.wheel(2, 2));
  await expect.poll(() => offset(page)).toBe(400);
  await expect.poll(() => offsetShown(page)).toBe(400);
  await page.mouse.click(60, 30);
  expect(await page.evaluate(() => window.list.log)).toEqual(['press 10']);
  await page.evaluate(() => window.list.change({ editor: true }));
  const [from, to] = await page.evaluate(async () => {
    window.list.wheel(1, 2);
    await window.list.frames(3);
    const from = performance.now() + performance.timeOrigin;
    window.list.block(300);
    return [from, performance.now() + performance.timeOrigin] as const;
  });
  // A picture that the page sent before the block can arrive during it.
  const during = (await drawn(page)).filter(({ time }) => time > from + 150 && time < to);
  expect(new Set(during.map(({ offset }) => offset)).size).toBeLessThan(2);
});

for (const [virtual, distance] of [
  ['list', 380],
  ['flow', 400],
] as const)
  test(`a virtual ${virtual} has the rows that a scroll passes`, async ({ page }) => {
    await open(page);
    await page.evaluate((virtual) => window.list.change({ virtual }), virtual);
    await expect.poll(() => offsetShown(page)).toBe(0);
    const [from, to] = await page.evaluate(async (virtual) => {
      // Two pages at once, which is farther than the rows that a still region has.
      if (virtual === 'list') window.list.wheel(2, 2);
      else window.list.fling(2000);
      await window.list.frames(3);
      const from = performance.now() + performance.timeOrigin;
      window.list.block(600);
      return [from, performance.now() + performance.timeOrigin] as const;
    }, virtual);
    const offsets = (await drawn(page))
      .filter(({ time, offset }) => time > from + 30 && time < to && !Number.isNaN(offset))
      .map(({ offset }) => offset);
    expect(new Set(offsets).size).toBeGreaterThan(5);
    expect(Math.max(...offsets)).toBeGreaterThan(distance);
    await expect.poll(() => apart(page), { timeout: 8000 }).toBeLessThan(2);
  });
