import { control, expect, test, type Control, type Page } from '../controls.ts';
import { present } from '../../src/present.ts';
import { decodeScreenshot } from './rendered-pixels.ts';

const view = { x: 0, y: 0, width: 420, height: 320 };
const field = (page: Page, index: number) => control(page, 'textbox', { name: `Field ${index}`, exact: true });
/** The End key would scroll the page on a Mac. */
const toEnd = (field: Control) => select(field, 1e6, 1e6);
const select = async (field: Control, start: number, end: number) =>
  (await field.typing()).evaluate(
    (input, [start, end]) => {
      if (input instanceof HTMLInputElement) input.setSelectionRange(start, end);
    },
    [start, end] as const,
  );
const leave = (page: Page) => page.locator('[data-ludic-editor]:focus').blur();
const act = (page: Page, ...names: string[]) => page.evaluate((names) => window.tiling.act(...names), names);
const log = (page: Page) => page.evaluate(() => window.tiling.log);
const region = (page: Page) => page.locator('[data-ludic-scroll]');
const scrollTo = (page: Page, top: number, behavior: ScrollBehavior = 'instant') =>
  region(page).evaluate((element, { top, behavior }) => element.scrollTo({ top, behavior }), { top, behavior });

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/browser/compositor-tiles/');
  await page.waitForFunction(() => 'tiling' in window);
});
/** Firefox on a machine without a graphics card may offer no WebGL 2 to workers at all. */
async function open(page: Page, options: { scrollMode?: 'auto' | 'native'; nativeScrollBudgetBytes?: number } = {}) {
  const info = await page.evaluate((options) => window.tiling.open(options), options);
  test.skip(!!info?.skipped.includes('compositor:no-webgl2'), 'This browser draws no WebGL 2 in a worker');
  expect(info?.backend).toBe('compositor');
}
type Color = 'mark' | 'field' | 'row' | 'press' | 'behind' | 'sheet' | 'changed';
const near: Record<Color, readonly [number, number, number]> = {
  mark: [255, 0, 255],
  field: [0, 255, 0],
  row: [32, 64, 192],
  press: [0, 255, 255],
  behind: [128, 64, 0],
  sheet: [255, 255, 255],
  changed: [255, 136, 0],
};
/** The colors down a column of the page, as `[color, first row, height]`. */
async function column(page: Page, x: number, colors: readonly Color[]) {
  const { width, height, channels, pixels } = decodeScreenshot(await page.screenshot({ clip: view, scale: 'css' }));
  const runs: [Color, number, number][] = [];
  for (let y = 0; y < height; y++) {
    const at = (y * width + x) * channels;
    const color = colors.find((name) => near[name].every((value, i) => Math.abs((pixels[at + i] ?? 0) - value) < 60));
    const last = runs.at(-1);
    if (color && last?.[0] === color && last[1] + last[2] === y) last[2]++;
    else if (color) runs.push([color, y, 1]);
  }
  return runs;
}
const marks = (page: Page) => column(page, 20, ['mark']);
/** How far each whole field is from the mark that belongs beside it. */
async function apart(page: Page) {
  const drawn = (await marks(page)).filter(([, , height]) => height > 25);
  const fields = (await column(page, 147, ['field'])).filter(([, , height]) => height > 25);
  // An error would end a poll. Before the first picture there is nothing to compare.
  if (fields.length < 4) return Infinity;
  return Math.max(...fields.map(([, y], i) => Math.abs(y - (drawn[i]?.[1] ?? Infinity))));
}
const settled = (page: Page) => expect.poll(() => apart(page)).toBeLessThanOrEqual(1);

test('draws the content of a native scroller in the worker, and its fields between', async ({ page }) => {
  await open(page);
  await settled(page);
  expect(await page.evaluate(() => window.tiling.scrolls().map(({ presentation }) => presentation))).toEqual([
    'native',
  ]);
  for (const top of [333, 1500, 2700, 40]) {
    await scrollTo(page, top);
    await settled(page);
  }
  const [scroll] = await page.evaluate(() => window.tiling.scrolls());
  expect(scroll?.tiles).toBeGreaterThan(3);
  expect(scroll?.rasterBytes).toBeLessThanOrEqual(16 * 1024 * 1024);
  expect(await log(page)).toEqual([]);
});

test('draws an inner glow on a tile', async ({ page }) => {
  await open(page);
  await settled(page);
  const lit = () => column(page, 260, ['sheet']);
  expect(await lit()).toEqual([]);
  await act(page, 'light');
  await expect.poll(async () => (await lit()).length).toBeGreaterThan(4);
  const rows = (await marks(page)).filter(([, , height]) => height === 30);
  const lights = (await lit()).filter(([, , height]) => height > 10);
  // Each light is round its row's middle, where the mark has its own, and ends before the edge of the row.
  for (const [, y, height] of rows)
    expect(lights.some(([, top, size]) => Math.abs(top + size / 2 - y - height / 2) <= 1)).toBe(true);
  for (const [, , height] of lights) expect(height).toBeLessThan(30);
  expect((await column(page, 320, ['sheet', 'row'])).every(([color]) => color === 'row')).toBe(true);
  expect(await page.evaluate(() => window.tiling.scrolls().map(({ presentation }) => presentation))).toEqual([
    'native',
  ]);
  expect(await log(page)).toEqual([]);
});

test('gives a tile its own part of what the worker drew', async ({ page }) => {
  await open(page);
  await settled(page);
  const tiles = await page.evaluate(() =>
    window.tiling.tiles().flatMap((tile) => {
      const pen = document.createElement('canvas').getContext('2d');
      if (!(tile instanceof HTMLCanvasElement) || !pen) return [];
      const box = tile.getBoundingClientRect();
      const scale = tile.width / box.width;
      const at = (x: number, y: number) => {
        pen.drawImage(tile, x * scale, y * scale, 1, 1, 0, 0, 1, 1);
        return [...pen.getImageData(0, 0, 1, 1).data].join();
      };
      const [right, bottom] = [box.width - 3, box.height - 3];
      return {
        off: Math.abs(tile.height - box.height * scale),
        height: box.height,
        corners: [at(2, 2), at(right, 2), at(2, bottom), at(right, bottom)],
      };
    }),
  );
  expect(tiles.length).toBeGreaterThan(3);
  for (const { off } of tiles) expect(off).toBeLessThan(1);
  // The first tile ends beside the mark of the third row.
  const row = '32,64,192,255';
  expect(tiles[0]).toMatchObject({ height: 128, corners: [row, row, '255,0,255,255', row] });
});

test('draws a tile again on the same canvas', async ({ browserName, page }) => {
  await open(page);
  await settled(page);
  const worker = present(page.workers()[0], 'worker');
  await worker.evaluate(() => {
    const copiedFrom: string[] = [];
    const make = self.createImageBitmap.bind(self);
    const spy = (image: ImageBitmapSource, x: number, y: number, width: number, height: number) => {
      copiedFrom.push(image.constructor.name);
      return make(image, x, y, width, height);
    };
    Object.assign(self, { copiedFrom, createImageBitmap: spy });
  });
  const before = await page.evaluateHandle(() => window.tiling.tiles());
  await act(page, 'mark');
  await expect.poll(async () => (await column(page, 20, ['changed'])).length).toBeGreaterThan(5);
  // In Chromium, bitmaps made from the WebGL canvas itself can come out black.
  const copied = await worker.evaluate(() => Reflect.get(self, 'copiedFrom') as string[]);
  expect(new Set(copied)).toEqual(new Set([browserName === 'chromium' ? 'ImageBitmap' : 'OffscreenCanvas']));
  expect(await marks(page)).toEqual([]);
  expect(await before.evaluate((tiles) => tiles.every((tile) => tile.isConnected))).toBe(true);
});

test('a field is edited while its region scrolls', async ({ page }) => {
  await open(page);
  await settled(page);
  await field(page, 3).click();
  await expect(field(page, 3)).toBeFocused();
  await toEnd(field(page, 3));
  await scrollTo(page, 120, 'smooth');
  await page.keyboard.type(' and more', { delay: 20 });
  await expect(field(page, 3)).toHaveValue('row 3 and more');
  await expect(field(page, 3)).toBeFocused();
  await select(field(page, 3), 0, 3);
  await scrollTo(page, 60, 'smooth');
  await page.keyboard.type('line');
  await expect(field(page, 3)).toHaveValue('line 3 and more');
  await expect(field(page, 3)).toHaveInfo({ selection: [4, 4] });
  // Typing can end a smooth scroll, so where it stops is up to the browser.
  await leave(page);
  await settled(page);
});

test('a press, a drag and the wheel reach a field in a region that the browser scrolls', async ({ page, isMobile }) => {
  await open(page);
  await scrollTo(page, 500);
  await settled(page);
  const input = field(page, 12);
  const at = async (x: number) => {
    const box = await input.boundingBox();
    return [box.x + x, box.y + box.height / 2] as const;
  };
  if (isMobile) await page.touchscreen.tap(...(await at(110)));
  else await page.mouse.click(...(await at(110)));
  await expect(input).toBeFocused();
  await expect(input).toHaveInfo({ selection: [6, 6] });
  if (isMobile) return;
  await expect(region(page)).toHaveCSS('cursor', 'text');
  await page.mouse.move(...(await at(110)));
  await page.mouse.down();
  await page.mouse.move(...(await at(40)), { steps: 3 });
  await page.mouse.move(...(await at(2)), { steps: 3 });
  await page.mouse.up();
  await expect(input).toHaveInfo({ selection: [0, 6] });
  await page.keyboard.type('a text that is longer than its field');
  const across = async () => (await input.info()).scroll?.[0] ?? 0;
  await expect.poll(across).toBeGreaterThan(100);
  // The field has more to show, so it scrolls itself first.
  const top = () => region(page).evaluate((element) => element.scrollTop);
  await page.mouse.move(...(await at(60)));
  const before = await across();
  await page.mouse.wheel(-50, 0);
  await expect.poll(across).toBeCloseTo(before - 50, 0);
  expect(await top()).toBe(500);
  await page.mouse.wheel(0, 60);
  await expect.poll(top).toBe(560);
  await settled(page);
  expect((await log(page)).filter((line) => !line.includes('='))).toEqual([]);
});

test('composition, the clipboard and undo work in a region that scrolls', async ({ page }) => {
  await open(page);
  await settled(page);
  const input = field(page, 2);
  await input.focus();
  await toEnd(input);
  await scrollTo(page, 80, 'smooth');
  const typing = await input.typing();
  const compose = (type: string, data: string, value?: string) =>
    typing.evaluate(
      (element, { type, data, value }) => {
        if (!(element instanceof HTMLInputElement)) return;
        element.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));
        if (value === undefined) return;
        element.value = value;
        element.dispatchEvent(new InputEvent('input', { data, bubbles: true, isComposing: type !== 'compositionend' }));
      },
      { type, data, value },
    );
  await compose('compositionstart', '');
  await compose('compositionupdate', 'に', 'row 2に');
  await compose('compositionupdate', '日', 'row 2日');
  await compose('compositionend', '日');
  await expect(input).toHaveValue('row 2日');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+x');
  await expect(input).toHaveValue('');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(input).toHaveValue('row 2日');
  await expect(input).toBeFocused();
});

test('controls between the fields are pressed where they show', async ({ page }) => {
  await open(page);
  await scrollTo(page, 500);
  await settled(page);
  const [first] = (await column(page, 245, ['press'])).filter(([, , height]) => height > 20);
  await page.mouse.click(245, present(first, 'button')[1] + 4);
  await expect.poll(() => log(page)).toEqual([expect.stringMatching(/^press 1\d$/)]);
});

test('a layer with a native scroller is moved by the page', async ({ page }) => {
  await open(page);
  await settled(page);
  await act(page, 'right');
  const left = () => region(page).evaluate((element) => element.getBoundingClientRect().left);
  await expect.poll(left).toBeGreaterThan(15);
  expect(await left()).toBeLessThan(70);
  await expect.poll(left, { timeout: 8000 }).toBe(70);
  await expect.poll(async () => (await column(page, 75, ['mark'])).length).toBeGreaterThan(4);
  expect(await log(page)).toEqual([]);
});

test('scrolls in the canvas while something covers the region', async ({ page }) => {
  await open(page, { scrollMode: 'auto' });
  await settled(page);
  const tiles = () => page.evaluate(() => window.tiling.tiles().length);
  expect(await tiles()).toBeGreaterThan(0);
  // The sheet moves in the worker, and must stay above the tiles for as long as it shows.
  await act(page, 'cover');
  await expect.poll(tiles).toBe(0);
  await expect.poll(async () => column(page, 200, ['sheet']), { timeout: 8000 }).toEqual([['sheet', 0, 320]]);
  await act(page, 'slide');
  for (let bottom = 320; bottom > 60;) {
    const shown = (await column(page, 200, ['sheet']))[0]?.[2] ?? 0;
    expect(shown).toBeLessThanOrEqual(bottom);
    if (shown > 0 && shown < 300) expect((await column(page, 200, ['press'])).length).toBeGreaterThan(0);
    bottom = shown;
  }
  await expect.poll(tiles, { timeout: 8000 }).toBeGreaterThan(0);
  await settled(page);
  expect(await log(page)).toEqual([]);
});

test('a field keeps its focus and text when its region leaves the tiles', async ({ page }) => {
  await open(page, { scrollMode: 'auto' });
  await settled(page);
  const tiles = () => page.evaluate(() => window.tiling.tiles().length);
  await field(page, 2).focus();
  await toEnd(field(page, 2));
  await page.keyboard.type('a');
  await act(page, 'cover');
  await expect.poll(tiles).toBe(0);
  await expect(field(page, 2)).toBeFocused();
  await page.keyboard.type('b');
  await act(page, 'uncover');
  await expect.poll(tiles, { timeout: 8000 }).toBeGreaterThan(0);
  await expect(field(page, 2)).toBeFocused();
  await page.keyboard.type('c');
  await expect(field(page, 2)).toHaveValue('row 2abc');
});

test('a field keeps its undo history when its region changes how it is drawn', async ({ page }) => {
  await open(page, { scrollMode: 'auto' });
  await settled(page);
  const tiles = () => page.evaluate(() => window.tiling.tiles().length);
  const input = field(page, 2);
  await input.focus();
  await toEnd(input);
  await (
    await input.typing()
  ).evaluate((element) => {
    for (const type of ['focus', 'blur']) element.addEventListener(type, () => window.tiling.log.push(type));
  });
  await page.keyboard.type('a');
  await act(page, 'cover');
  await expect.poll(tiles).toBe(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(input).toHaveValue('row 2');
  await page.keyboard.type('b');
  await act(page, 'uncover');
  await expect.poll(tiles, { timeout: 8000 }).toBeGreaterThan(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(input).toHaveValue('row 2');
  expect((await log(page)).filter((line) => !line.includes('='))).toEqual([]);
  // It goes on in its region, and is where its row is.
  await leave(page);
  await settled(page);
  await scrollTo(page, 40);
  await settled(page);
});

test('composition goes on when a region changes how it is drawn', async ({ browserName, page }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium lets a test compose as an input method does');
  await open(page, { scrollMode: 'auto' });
  await settled(page);
  const tiles = () => page.evaluate(() => window.tiling.tiles().length);
  const input = field(page, 2);
  await input.focus();
  await toEnd(input);
  await (
    await input.typing()
  ).evaluate((element) => {
    for (const type of ['compositionstart', 'compositionend'])
      element.addEventListener(type, () => window.tiling.log.push(type));
  });
  const client = await page.context().newCDPSession(page);
  const compose = (text: string) =>
    client.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  const events = async () => (await log(page)).filter((line) => line.startsWith('composition'));
  await compose('に');
  await act(page, 'cover');
  await expect.poll(tiles).toBe(0);
  await compose('にほ');
  await act(page, 'uncover');
  await expect.poll(tiles, { timeout: 8000 }).toBeGreaterThan(0);
  await compose('にほん');
  expect(await events()).toEqual(['compositionstart']);
  await client.send('Input.insertText', { text: '日本' });
  await expect(input).toHaveValue('row 2日本');
  expect(await events()).toEqual(['compositionstart', 'compositionend']);
});

/** The worker takes no pixels of a tile until `letGo`. With `first`, only the first three wait. */
const hold = (page: Page, first = false) =>
  present(page.workers()[0], 'worker').evaluate((first) => {
    const make = self.createImageBitmap.bind(self);
    const waiting: (() => void)[] = [];
    let held = 0;
    const slow = async (...args: [ImageBitmapSource, number, number, number, number]) => {
      const bitmap = await make(...args);
      if (!first || ++held <= 3) await new Promise<void>((resolve) => waiting.push(resolve));
      return bitmap;
    };
    const go = () => waiting.splice(0).forEach((resolve) => resolve());
    addEventListener('let-go', go);
    Object.assign(self, { createImageBitmap: slow, waiting });
  }, first);
const letGo = (page: Page) =>
  present(page.workers()[0], 'worker').evaluate(() => {
    dispatchEvent(new Event('let-go'));
  });
const waiting = (page: Page) =>
  present(page.workers()[0], 'worker').evaluate(() => Number(Reflect.get(Reflect.get(self, 'waiting'), 'length')));

test('an older picture of a tile never replaces a newer one', async ({ page }) => {
  await open(page);
  await settled(page);
  await hold(page, true);
  await act(page, 'mark');
  await expect.poll(() => waiting(page)).toBeGreaterThan(2);
  await page.waitForTimeout(100);
  await act(page, 'light');
  const lit = async () => (await column(page, 260, ['sheet'])).length;
  await expect.poll(lit).toBeGreaterThan(4);
  await letGo(page);
  await page.waitForTimeout(300);
  expect(await lit()).toBeGreaterThan(4);
});

test('a region shows its content while tiles of another height are drawn', async ({ page }) => {
  await open(page);
  await settled(page);
  await act(page, 'shrink');
  await expect.poll(async () => (await marks(page)).length).toBe(2);
  await hold(page);
  await page.addStyleTag({ content: 'canvas { height: 110px }' });
  await expect.poll(() => waiting(page)).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  expect((await marks(page)).length).toBeGreaterThan(0);
  await letGo(page);
  await expect.poll(async () => (await marks(page)).length).toBeGreaterThan(0);
});

test('without room for its tiles a region scrolls in the canvas, or says so', async ({ page }) => {
  await open(page, { scrollMode: 'auto', nativeScrollBudgetBytes: 100_000 });
  await settled(page);
  expect(await page.evaluate(() => window.tiling.tiles().length)).toBe(0);
  await page.evaluate(() => window.tiling.destroy());
  await open(page, { scrollMode: 'native', nativeScrollBudgetBytes: 100_000 });
  await expect.poll(() => log(page)).toEqual([expect.stringContaining('within the raster budget')]);
});

test('two regions share the budget', async ({ page }) => {
  // Tiles of 180 by 128 pixels: twelve fit, and each region needs four.
  const info = await page.evaluate(
    (budget) => {
      return window.tiling.open({ scrollMode: 'native', nativeScrollBudgetBytes: budget }, 60, true);
    },
    180 * 128 * 4 * 12 * (await page.evaluate(() => Math.min(devicePixelRatio, 2) ** 2)),
  );
  test.skip(!!info?.skipped.includes('compositor:no-webgl2'), 'This browser draws no WebGL 2 in a worker');
  await expect
    .poll(() => page.evaluate(() => window.tiling.scrolls().map(({ presentation, tiles }) => [presentation, tiles])))
    .toEqual([
      ['native', 6],
      ['native', 6],
    ]);
  expect(await log(page)).toEqual([]);
});

test('an image is freed when the tiles that kept it are gone before they were drawn', async ({ page }) => {
  await open(page);
  await settled(page);
  const worker = present(page.workers()[0], 'worker');
  await worker.evaluate(async () => {
    const { deleteTexture } = WebGL2RenderingContext.prototype;
    Object.assign(self, { freed: 0 });
    WebGL2RenderingContext.prototype.deleteTexture = function (texture) {
      Object.assign(self, { freed: Number(Reflect.get(self, 'freed')) + 1 });
      deleteTexture.call(this, texture);
    };
    const bitmap = await createImageBitmap(new ImageData(1, 1));
    const hear = (data: object) => dispatchEvent(new MessageEvent('message', { data }));
    hear({ type: 'bitmap', id: 9999, bitmap, premultiply: false });
    hear({ type: 'tile', id: 9999, turn: 0, picture: {} });
    hear({ type: 'release', id: 9999 });
    hear({ type: 'drop-tiles', tiles: [9999], token: 0 });
  });
  await expect.poll(() => worker.evaluate(() => Number(Reflect.get(self, 'freed')))).toBe(1);
  expect(await log(page)).toEqual([]);
});

test('a region outlives two workers that fail', async ({ page }) => {
  await open(page);
  await settled(page);
  const fail = () =>
    present(page.workers()[0], 'worker').evaluate(() => {
      setTimeout(() => {
        throw new Error('Out of order');
      }, 0);
    });
  const restored = (times: number) =>
    expect.poll(async () => (await log(page)).filter((line) => line === 'restored').length).toBe(times);
  await scrollTo(page, 700);
  await fail();
  await restored(1);
  await settled(page);
  expect(await region(page).evaluate((element) => element.scrollTop)).toBe(700);
  // The page draws after the second failure, and scrolls the region in the same way.
  await fail();
  await restored(2);
  await settled(page);
  expect(await page.evaluate(() => window.tiling.info()?.backend)).not.toBe('compositor');
  await field(page, 15).fill('still here');
  await expect(field(page, 15)).toHaveValue('still here');
});

test('leaves nothing behind', async ({ page }) => {
  await open(page);
  await settled(page);
  await act(page, 'hide');
  await expect.poll(() => page.evaluate(() => window.tiling.tiles().length)).toBe(0);
  await expect.poll(async () => (await column(page, 20, ['mark', 'behind', 'row'])).length).toBe(0);
  await page.evaluate(() => window.tiling.destroy());
  expect(await page.locator('[data-ludic-canvas], [data-ludic-scroll]').count()).toBe(0);
  expect(await log(page)).toEqual([]);
});
