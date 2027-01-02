import { expect, test, type Locator, type Page } from '@playwright/test';
import { present } from '../../src/present.ts';
import { decodeScreenshot } from './rendered-pixels.ts';

const view = { x: 0, y: 0, width: 420, height: 240 };
const first = (page: Page) => page.getByRole('textbox', { name: 'First' });
/** The End key would scroll the page on a Mac. */
const toEnd = (field: Locator) =>
  field.evaluate((input) => {
    if (input instanceof HTMLInputElement) input.setSelectionRange(input.value.length, input.value.length);
  });
const second = (page: Page) => page.getByRole('textbox', { name: 'Second' });
const surfaces = (page: Page) => page.evaluate(() => window.fields.surfaces());
const act = (page: Page, ...names: string[]) => page.evaluate((names) => window.fields.act(...names), names);

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/browser/compositor-fields/');
  await page.waitForFunction(() => 'fields' in window);
});
/** Firefox on a machine without a graphics card may offer no WebGL 2 to workers at all. */
async function open(page: Page) {
  const info = await page.evaluate(() => window.fields.open());
  test.skip(!!info?.skipped.includes('compositor:no-webgl2'), 'This browser draws no WebGL 2 in a worker');
  expect(info?.backend).toBe('compositor');
  await expect.poll(async () => (await marks(page)).pixels).toEqual({ left: 20, right: 40 });
}
/** On the row through the middle of the first field: the columns of the canvas' mark, and of the field. */
async function marks(page: Page, row = 35) {
  const { width, channels, pixels } = decodeScreenshot(await page.screenshot({ clip: view, scale: 'css' }));
  const span = (near: (r: number, g: number, b: number) => boolean) => {
    let left: number | undefined;
    let right: number | undefined;
    for (let x = 0; x < width; x++) {
      const at = (row * width + x) * channels;
      if (!near(pixels[at] ?? 0, pixels[at + 1] ?? 0, pixels[at + 2] ?? 0)) continue;
      left ??= x;
      // The second field follows the first one's column, so stop at the first gap.
      if (right !== undefined && x > right) break;
      right = x + 1;
    }
    return { left, right };
  };
  return {
    pixels: span((r, g, b) => r > 100 && g < 60 && b > 100 && Math.abs(r - b) < 90),
    field: span((r, g, b) => g > 100 && r < 90 && b < 110),
  };
}
const moving = async (page: Page, past = 30) =>
  expect.poll(async () => (await first(page).boundingBox())?.x ?? 0).toBeGreaterThan(past);

test('a field and the pixels around it move together', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right');
  await moving(page, 45);
  await expect.poll(() => surfaces(page)).toBe(1);
  // They move separately until the layer's own canvas is on the screen.
  const apart = ({ pixels, field }: Awaited<ReturnType<typeof marks>>) =>
    Math.abs((field.left ?? NaN) - (pixels.right ?? NaN));
  await expect.poll(async () => apart(await marks(page))).toBeLessThanOrEqual(1);
  let furthest = 0;
  for (let i = 0; i < 6; i++) {
    const seen = await marks(page);
    expect(apart(seen)).toBeLessThanOrEqual(1);
    furthest = Math.max(furthest, seen.field.left ?? 0);
  }
  expect(furthest).toBeGreaterThan(45);
  // At rest the layer is back in the picture, and its canvas is gone.
  await expect.poll(() => surfaces(page), { timeout: 8000 }).toBe(0);
  expect(await marks(page)).toMatchObject({ pixels: { left: 220, right: 240 }, field: { left: 240 } });
  expect(await first(page).evaluate((field) => field.parentElement?.getAnimations().length)).toBe(0);
});

test('a panel that blurs what is behind it gets no canvas of its own', async ({ page }) => {
  await open(page);
  await act(page, 'glass', 'slow');
  await act(page, 'right');
  await moving(page, 45);
  for (let i = 0; i < 4; i++) {
    expect(await surfaces(page)).toBe(0);
    await page.waitForTimeout(100);
  }
  // The page moves the field and the worker draws the panel, so they only have to meet where the panel rests.
  await expect.poll(async () => (await first(page).boundingBox())?.x, { timeout: 8000 }).toBe(240);
  await expect.poll(async () => (await marks(page)).pixels).toEqual({ left: 220, right: 240 });
  expect((await marks(page)).field.left).toBe(240);
});

test('a panel that starts to blur on its way gives its canvas back', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right');
  await expect.poll(() => surfaces(page)).toBe(1);
  await act(page, 'glass');
  await expect.poll(() => surfaces(page)).toBe(0);
  expect((await first(page).boundingBox())?.x).toBeLessThan(240);
  await expect.poll(async () => (await first(page).boundingBox())?.x, { timeout: 8000 }).toBe(240);
  expect(await marks(page)).toMatchObject({ pixels: { left: 220, right: 240 }, field: { left: 240 } });
});

test('the pixels follow the fields that are left when the first one is hidden', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right');
  await expect.poll(() => surfaces(page)).toBe(1);
  await moving(page, 60);
  // The second field takes the first one's place.
  await act(page, 'alone');
  await expect(first(page)).toBeHidden();
  const before = (await second(page).boundingBox())?.x ?? 0;
  await act(page, 'left');
  await expect.poll(async () => (await second(page).boundingBox())?.x).toBeLessThan(before - 10);
  const apart = async () => {
    const { pixels, field } = await marks(page);
    return Math.abs((field.left ?? NaN) - (pixels.right ?? NaN));
  };
  for (let i = 0; i < 4; i++) expect(await apart()).toBeLessThanOrEqual(1);
  expect(await surfaces(page)).toBe(1);
  // The pixels stay under a field that returns.
  await act(page, 'together');
  await expect.poll(apart).toBeLessThanOrEqual(1);
  expect(await surfaces(page)).toBe(1);
  await expect.poll(() => surfaces(page), { timeout: 8000 }).toBe(0);
  expect(await marks(page)).toMatchObject({ pixels: { left: 20, right: 40 }, field: { left: 40 } });
});

test('nothing stays on the screen of a layer that has only fields left', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right');
  await expect.poll(() => surfaces(page)).toBe(1);
  await moving(page, 60);
  await expect.poll(async () => (await marks(page)).pixels.left).toBeGreaterThan(40);
  await act(page, 'bare');
  await expect.poll(async () => (await marks(page)).pixels.left).toBeUndefined();
  await expect.poll(() => surfaces(page)).toBe(0);
  expect((await first(page).boundingBox())?.x).toBeLessThan(240);
  // What is drawn again goes along with the fields.
  await act(page, 'drawn');
  await expect.poll(async () => (await marks(page)).pixels.left).toBeGreaterThan(40);
  await expect.poll(async () => (await first(page).boundingBox())?.x, { timeout: 8000 }).toBe(240);
  await expect.poll(async () => (await marks(page)).pixels).toEqual({ left: 220, right: 240 });
  expect(await surfaces(page)).toBe(0);
});

test('what moves by itself inside the layer is not cut where the layer ended at first', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right', 'drift');
  await expect.poll(() => surfaces(page)).toBe(1);
  // The inner layer has arrived by now, outside the panel, which still moves.
  await moving(page, 125);
  const { width, channels, pixels } = decodeScreenshot(await page.screenshot({ clip: view, scale: 'css' }));
  const row = Array.from({ length: width }, (_, x) => [...pixels.subarray((96 * width + x) * channels).subarray(0, 3)]);
  const columns = (near: (r: number, g: number, b: number) => boolean) =>
    row.flatMap(([r = 0, g = 0, b = 0], x) => (near(r, g, b) ? [x] : []));
  const panel = columns((r, _, b) => r < 90 && b > 150);
  const inner = columns((r, g, b) => r > 200 && g > 200 && b < 90);
  expect(Math.abs(inner.length - 10)).toBeLessThanOrEqual(1);
  expect(Math.abs((inner[0] ?? NaN) - (panel[0] ?? NaN) - 180)).toBeLessThanOrEqual(1);
  expect(await surfaces(page)).toBe(1);
});

/** Reads one pixel of a canvas in the page. */
const pixel = (page: Page, kind: 'layer' | 'compositor', x: number, y: number) =>
  page.evaluate(
    ([kind, x, y]) => {
      const source = document.querySelector<HTMLCanvasElement>(`[data-ludic-canvas="${kind}"]`);
      const pen = document.createElement('canvas').getContext('2d');
      if (!source || !pen) return;
      pen.drawImage(source, x < 0 ? source.width + x : x, y < 0 ? source.height + y : y, 1, 1, 0, 0, 1, 1);
      return [...pen.getImageData(0, 0, 1, 1).data].join();
    },
    [kind, x, y] as const,
  );

for (const [than, size] of [
  ['smaller', '420px'],
  ['larger', '120px'],
] as const)
  test(`a layer that is ${than} than the picture comes whole, and the picture stays`, async ({ browserName, page }) => {
    await page.evaluate((size) => {
      const canvas = document.querySelector('canvas');
      canvas?.style.setProperty('width', size);
      if (size === '120px') canvas?.style.setProperty('height', '90px');
    }, size);
    const info = await page.evaluate(() => window.fields.open());
    test.skip(!!info?.skipped.includes('compositor:no-webgl2'), 'This browser draws no WebGL 2 in a worker');
    await page.waitForTimeout(200);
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
    await act(page, 'slow');
    await act(page, 'right');
    await expect.poll(() => surfaces(page)).toBe(1);
    await expect.poll(() => pixel(page, 'layer', 3, -4)).toBe('255,255,0,255');
    expect(await pixel(page, 'layer', -4, 40)).toBe('32,64,192,255');
    // What moves inside the layer has it drawn again for each picture, which must not cost the picture a frame.
    // The checks above can take as long as the layer moves, so that ends first, and it sets off again.
    await expect.poll(() => surfaces(page), { timeout: 8000 }).toBe(0);
    await worker.evaluate(() => {
      const copied: unknown = Reflect.get(self, 'copiedFrom');
      if (Array.isArray(copied)) copied.length = 0;
    });
    const { seen, surfaces: left } = await page.evaluate(async () => {
      window.fields.act('left');
      while (!window.fields.surfaces()) await new Promise(requestAnimationFrame);
      window.fields.act('drift');
      const picture = document.querySelector<HTMLCanvasElement>('[data-ludic-canvas="compositor"]');
      const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const seen = new Set<number>();
      const end = performance.now() + 900;
      while (picture && pen && performance.now() < end) {
        await new Promise(requestAnimationFrame);
        pen.clearRect(0, 0, 1, 1);
        pen.drawImage(picture, 2, 2, 1, 1, 0, 0, 1, 1);
        seen.add(pen.getImageData(0, 0, 1, 1).data[3] ?? NaN);
      }
      return { seen: [...seen], surfaces: window.fields.surfaces() };
    });
    expect(seen).toEqual([255]);
    expect(left).toBe(1);
    // In Chromium, bitmaps made from the WebGL canvas itself can come out black.
    const copied = await worker.evaluate(() => Reflect.get(self, 'copiedFrom') as string[]);
    expect(copied.length).toBeGreaterThan(5);
    expect(new Set(copied)).toEqual(new Set([browserName === 'chromium' ? 'ImageBitmap' : 'OffscreenCanvas']));
  });

test('a layer goes under what appears on its way', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right');
  await page.waitForFunction(() => window.fields.surfaces() === 1);
  // They do not touch yet. Watched from inside, because the motion does not wait for the test.
  const at = await first(page).evaluate(async (field) => {
    window.fields.act('cover');
    while (window.fields.surfaces()) await new Promise(requestAnimationFrame);
    return field.getBoundingClientRect().x;
  });
  // Touching starts at 170.
  expect(at).toBeLessThan(160);
  await moving(page, 190);
  expect(await surfaces(page)).toBe(0);
  const { width, channels, pixels } = decodeScreenshot(await page.screenshot({ clip: view, scale: 'css' }));
  expect([...pixels.subarray((14 * width + 320) * channels).subarray(0, 3)]).toEqual([255, 255, 255]);
});

test('scale and opacity reach the field as they reach the pixels', async ({ page }) => {
  await open(page);
  // A spring may overshoot below zero, so the page keeps one that scales. A curve that cannot is carried.
  await act(page, 'slow');
  await act(page, 'grow');
  await expect.poll(() => surfaces(page)).toBe(1);
  await expect.poll(() => surfaces(page), { timeout: 8000 }).toBe(0);
  await expect.poll(async () => (await first(page).boundingBox())?.width).toBe(150);
  const box = present((await first(page).boundingBox()) ?? undefined, 'box');
  const grown = await marks(page, Math.round(box.y + 15));
  expect(Math.abs((grown.field.left ?? 0) - box.x)).toBeLessThanOrEqual(1);
  expect(Math.abs((grown.field.left ?? 0) - (grown.pixels.right ?? 0))).toBeLessThanOrEqual(1);
  await act(page, 'fade');
  await expect.poll(() => surfaces(page)).toBe(1);
  await expect.poll(() => surfaces(page), { timeout: 8000 }).toBe(0);
  expect(await first(page).evaluate((field) => getComputedStyle(field).opacity)).toBe('0.5');
});

test('typing, the caret, the selection and undo go on in a field that moves', async ({ page, browserName }) => {
  await open(page);
  await act(page, 'slow');
  await first(page).focus();
  await act(page, 'right');
  await moving(page, 45);
  await toEnd(first(page));
  await page.keyboard.type('!?');
  await expect(first(page)).toHaveValue('one!?');
  await page.keyboard.press('ArrowLeft');
  const caret = () =>
    first(page).evaluate((field) =>
      field instanceof HTMLInputElement ? [field.selectionStart, field.selectionEnd] : [],
    );
  expect(await caret()).toEqual([4, 4]);
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await caret()).toEqual([2, 4]);
  await page.keyboard.type('x');
  await expect(first(page)).toHaveValue('onx?');
  await expect(first(page)).toBeFocused();
  expect(await surfaces(page)).toBe(1);
  await page.keyboard.press(browserName === 'webkit' ? 'Meta+z' : 'ControlOrMeta+z');
  await expect(first(page)).not.toHaveValue('onx?');
  await expect.poll(() => surfaces(page), { timeout: 8000 }).toBe(0);
  await expect(first(page)).toBeFocused();
});

test('the clipboard works in a field that moves', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await first(page).focus();
  await act(page, 'right');
  await moving(page, 45);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+x');
  await expect(first(page)).toHaveValue('');
  await second(page).focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(second(page)).toHaveValue('one');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(second(page)).toHaveValue('oneone');
  expect(await surfaces(page)).toBe(1);
});

test('a composition is not disturbed by motion that starts, turns around or ends', async ({ page, browserName }) => {
  await open(page);
  await first(page).focus();
  await toEnd(first(page));
  const ends = await first(page).evaluateHandle((field) => {
    const ends: string[] = [];
    for (const type of ['compositionend', 'blur']) field.addEventListener(type, () => ends.push(type));
    return ends;
  });
  // Only Chromium lets a test compose as an input method does. Elsewhere the events stand in for one.
  const session = browserName === 'chromium' ? await page.context().newCDPSession(page) : undefined;
  const compose = async (text: string) => {
    if (session) {
      await session.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      return;
    }
    await first(page).evaluate((field, text) => {
      if (!(field instanceof HTMLInputElement)) return;
      if (text === 'に') field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      field.dispatchEvent(new CompositionEvent('compositionupdate', { data: text, bubbles: true }));
      field.value = `one${text}`;
      field.dispatchEvent(new InputEvent('input', { data: text, isComposing: true, bubbles: true }));
    }, text);
  };
  await compose('に');
  await act(page, 'right');
  await moving(page);
  await compose('にほ');
  await act(page, 'left');
  await page.waitForTimeout(100);
  await compose('にほん');
  await expect.poll(() => surfaces(page), { timeout: 8000 }).toBe(0);
  expect(await ends.jsonValue()).toEqual([]);
  await expect(first(page)).toHaveValue('oneにほん');
  if (session) await session.send('Input.insertText', { text: '日本' });
  else
    await first(page).evaluate((field) => {
      if (field instanceof HTMLInputElement) field.value = 'one日本';
      field.dispatchEvent(new CompositionEvent('compositionend', { data: '日本', bubbles: true }));
    });
  await expect(first(page)).toHaveValue('one日本');
  expect(await page.evaluate(() => window.fields.log.at(-1))).toBe('First=one日本');
});

test('a field is pressed where it shows', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right');
  await moving(page, 60);
  await page.mouse.click(30, 35);
  await expect(first(page)).not.toBeFocused();
  const box = present((await first(page).boundingBox()) ?? undefined, 'box');
  await page.mouse.click(box.x + 60, box.y + 15);
  await expect(first(page)).toBeFocused();
});

test('a new target takes over without a jump', async ({ page }) => {
  await open(page);
  const path = await page.evaluate(async () => {
    const field = document.querySelector('input');
    const path: { x: number; time: number }[] = [];
    const watch = async (ms: number) => {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        const time = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
        path.push({ x: field?.getBoundingClientRect().x ?? NaN, time });
      }
    };
    window.fields.act('right');
    await watch(200);
    window.fields.act('left');
    await watch(700);
    return path;
  });
  const top = Math.max(...path.map(({ x }) => x));
  expect(top).toBeGreaterThan(60);
  expect(top).toBeLessThan(239);
  path.forEach(({ x, time }, i) => {
    const before = path[i - 1];
    // The spring never passes 1000 pixels a second. A late frame may cover more ground.
    if (before) expect(Math.abs(x - before.x)).toBeLessThan(Math.max(1, (time - before.time) * 1.5));
  });
  await expect.poll(() => surfaces(page), { timeout: 8000 }).toBe(0);
  expect(await marks(page)).toMatchObject({ pixels: { left: 20, right: 40 }, field: { left: 40 } });
});

test('a layer stays with the page while another one moves its field, or something covers it', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right');
  await expect.poll(() => surfaces(page)).toBe(1);
  await act(page, 'nudge');
  const between = () =>
    page.evaluate(() => {
      const [first, second] = [...document.querySelectorAll('input')].map((input) => input.getBoundingClientRect().x);
      return { apart: (second ?? 0) - (first ?? 0), surfaces: window.fields.surfaces() };
    });
  await expect.poll(async () => (await between()).apart).toBeGreaterThan(0);
  expect((await between()).surfaces).toBe(1);
  await expect.poll(() => surfaces(page), { timeout: 8000 }).toBe(0);
  await expect.poll(async () => (await second(page).boundingBox())?.x).toBe(260);
  // It lies over the layer now, so its canvas could not be over the layer's.
  await act(page, 'cover');
  await act(page, 'left');
  await moving(page, 1);
  await page.waitForTimeout(200);
  expect(await surfaces(page)).toBe(0);
  // The two move separately here, so they only have to meet where the layer rests.
  await expect.poll(async () => (await first(page).boundingBox())?.x, { timeout: 8000 }).toBe(40);
  await expect.poll(async () => (await marks(page)).pixels).toEqual({ left: 20, right: 40 });
  expect((await marks(page)).field.left).toBe(40);
  expect(await surfaces(page)).toBe(0);
});

test('nothing is left of a layer that goes away while it moves', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right');
  await expect.poll(() => surfaces(page)).toBe(1);
  await act(page, 'hide');
  await expect.poll(() => surfaces(page)).toBe(0);
  await expect.poll(async () => (await marks(page)).pixels.left).toBeUndefined();
  expect(await page.locator('[data-ludic-editor-frame]').count()).toBe(0);
  await page.evaluate(() => window.fields.destroy());
  expect(await page.locator('[data-ludic-canvas]').count()).toBe(0);
  expect(await page.evaluate(() => window.fields.log)).toEqual([]);
});

test('a field keeps its text and can be edited after a worker fails while it moves', async ({ page }) => {
  await open(page);
  const fail = () =>
    present(page.workers()[0], 'worker').evaluate(() => {
      setTimeout(() => {
        throw new Error('Out of order');
      }, 0);
    });
  const logged = (entry: string, times: number) =>
    expect
      .poll(() => page.evaluate((entry) => window.fields.log.filter((line) => line === entry).length, entry))
      .toBe(times);
  await first(page).focus();
  await act(page, 'slow');
  await act(page, 'right');
  await expect.poll(() => surfaces(page)).toBe(1);
  await page.keyboard.type('!');
  await fail();
  await logged('restored', 1);
  // Nothing can be drawn in between, so a field gives up the focus, as with any lost context.
  await first(page).focus();
  await toEnd(first(page));
  await page.keyboard.type('?');
  // The page finishes what was under way. The new worker takes the next motion.
  await expect.poll(async () => (await first(page).boundingBox())?.x, { timeout: 8000 }).toBe(240);
  await act(page, 'left');
  await expect.poll(() => surfaces(page)).toBe(1);
  // After the second failure the page draws, and it moves the field as well.
  await fail();
  await logged('restored', 2);
  await expect.poll(() => surfaces(page)).toBe(0);
  await first(page).focus();
  await toEnd(first(page));
  await page.keyboard.type('.');
  await expect(first(page)).toHaveValue('one!?.');
  // Its focus ring covers part of the mark.
  await first(page).blur();
  await expect
    .poll(async () => marks(page), { timeout: 8000 })
    .toMatchObject({ pixels: { left: 20, right: 40 }, field: { left: 40 } });
});

test('without a compositor an editor has no frame', async ({ page }) => {
  await page.evaluate(() => window.fields.open({ compositor: false }));
  await expect(first(page)).toBeVisible();
  expect(await page.locator('[data-ludic-editor-frame]').count()).toBe(0);
});
