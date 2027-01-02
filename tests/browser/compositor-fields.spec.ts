import { control, expect, test, type Page } from '../controls.ts';
import { present } from '../../src/present.ts';
import { decodeScreenshot } from './rendered-pixels.ts';

const view = { x: 0, y: 0, width: 420, height: 240 };
const first = (page: Page) => control(page, 'textbox', { name: 'First' });
const second = (page: Page) => control(page, 'textbox', { name: 'Second' });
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
const moving = async (page: Page, past = 50) =>
  expect.poll(async () => (await first(page).boundingBox()).x).toBeGreaterThan(past);
const rests = async (page: Page, x: number) =>
  expect.poll(async () => (await first(page).boundingBox()).x, { timeout: 8000 }).toBe(x);
const apart = ({ pixels, field }: Awaited<ReturnType<typeof marks>>) =>
  Math.abs((field.left ?? NaN) - (pixels.right ?? NaN));

test('a field and the pixels around it move together, without a canvas of their own', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right');
  let furthest = 0;
  // A fast machine takes eight pictures before it has gone anywhere.
  for (let i = 0; i < 8 || furthest < 60; i++) {
    const seen = await marks(page);
    expect(apart(seen)).toBeLessThanOrEqual(1);
    furthest = Math.max(furthest, seen.field.left ?? 0);
  }
  expect(await surfaces(page)).toBe(0);
  await rests(page, 240);
  await expect.poll(() => marks(page)).toMatchObject({ pixels: { left: 220, right: 240 }, field: { left: 240 } });
});

test('a layer with fields goes under what is drawn over it', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right', 'cover');
  await moving(page, 190);
  const { width, channels, pixels } = decodeScreenshot(await page.screenshot({ clip: view, scale: 'css' }));
  expect([...pixels.subarray((14 * width + 320) * channels).subarray(0, 3)]).toEqual([255, 255, 255]);
});

test('scale and opacity reach the field as they reach the pixels', async ({ page }) => {
  await open(page);
  await act(page, 'grow');
  await expect.poll(async () => (await first(page).boundingBox()).width, { timeout: 8000 }).toBe(150);
  const box = await first(page).boundingBox();
  const row = Math.round(box.y + 15);
  await expect.poll(async () => apart(await marks(page, row))).toBeLessThanOrEqual(1);
  expect(Math.abs(((await marks(page, row)).field.left ?? 0) - box.x)).toBeLessThanOrEqual(1);
  const green = async () => {
    const { width, channels, pixels } = decodeScreenshot(await page.screenshot({ clip: view, scale: 'css' }));
    const { x, y } = await first(page).boundingBox();
    return pixels[(Math.round(y + 6) * width + Math.round(x + 80)) * channels + 1] ?? 0;
  };
  expect(await green()).toBe(255);
  await act(page, 'fade');
  // Half of the field's green, over the panel and the background.
  await expect.poll(green, { timeout: 8000 }).toBeLessThan(160);
  expect(await green()).toBeGreaterThan(110);
});

test('typing, the caret, the selection and undo go on in a field that moves', async ({ page, browserName }) => {
  await open(page);
  await act(page, 'slow');
  await first(page).focus();
  await act(page, 'right');
  await moving(page);
  await first(page).press('End');
  await page.keyboard.type('!?');
  await expect(first(page)).toHaveValue('one!?');
  await page.keyboard.press('ArrowLeft');
  await expect(first(page)).toHaveInfo({ selection: [4, 4] });
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(first(page)).toHaveInfo({ selection: [2, 4] });
  await page.keyboard.type('x');
  await expect(first(page)).toHaveValue('onx?');
  await expect(first(page)).toBeFocused();
  await page.keyboard.press(browserName === 'webkit' ? 'Meta+z' : 'ControlOrMeta+z');
  await expect(first(page)).not.toHaveValue('onx?');
  await rests(page, 240);
  await expect(first(page)).toBeFocused();
});

test('the clipboard works in a field that moves', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await first(page).focus();
  await act(page, 'right');
  await moving(page);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+x');
  await expect(first(page)).toHaveValue('');
  await second(page).focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(second(page)).toHaveValue('one');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(second(page)).toHaveValue('oneone');
});

test('a composition is not disturbed by motion that starts, turns around or ends', async ({ page, browserName }) => {
  await open(page);
  const typing = await first(page).typing();
  await first(page).press('End');
  const ends = await typing.evaluateHandle((field) => {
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
    await typing.evaluate((field, text) => {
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
  await rests(page, 40);
  expect(await ends.jsonValue()).toEqual([]);
  await expect(first(page)).toHaveValue('oneにほん');
  if (session) await session.send('Input.insertText', { text: '日本' });
  else
    await typing.evaluate((field) => {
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
  const box = await first(page).boundingBox();
  await page.mouse.click(box.x + 60, box.y + 15);
  await expect(first(page)).toBeFocused();
});

test('a panel that starts to blur what is behind it keeps its field in step', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right');
  await moving(page);
  await act(page, 'glass');
  for (let i = 0; i < 4; i++) expect(apart(await marks(page))).toBeLessThanOrEqual(1);
  await rests(page, 240);
  await expect.poll(() => marks(page)).toMatchObject({ pixels: { left: 220, right: 240 }, field: { left: 240 } });
});

for (const [turn, radians] of [
  ['quarter', Math.PI / 2],
  ['half', Math.PI],
] as const)
  test(`a field that is turned by a ${turn} takes presses and drags where its text shows`, async ({ page }) => {
    await open(page);
    const flat = await first(page).boundingBox();
    await act(page, turn);
    // The layer's middle does not turn, and the field keeps its place from there.
    const [panel, pad] = [{ width: 160, height: 90 }, 10];
    const pivot = { x: pad + 100 + panel.width / 2, y: pad + 50 + panel.height / 2 };
    const from = { x: flat.x - pad - panel.width / 2, y: flat.y + flat.height / 2 - pad - panel.height / 2 };
    // All of it stays clear of the region's edges, where browsers round differently.
    /** A place in the field, `along` from its own left edge, on its middle line. */
    const at = (along: number) => {
      const [x, y] = [from.x + along, from.y];
      const [sin, cos] = [Math.sin(radians), Math.cos(radians)];
      return [pivot.x + x * cos - y * sin, pivot.y + x * sin + y * cos] as const;
    };
    const ends = [at(0), at(flat.width)];
    const left = Math.min(...ends.map(([x]) => x)) - (turn === 'quarter' ? flat.height / 2 : 0);
    // A spring passes its end before it rests there.
    let last = NaN;
    const still = async () => {
      const { x } = await first(page).boundingBox();
      const rests = x === last && Math.abs(x - left) < 0.5;
      last = x;
      return rests;
    };
    await expect.poll(still, { timeout: 8000 }).toBe(true);
    await page.mouse.click(...at(5));
    await expect(first(page)).toBeFocused();
    await expect(first(page)).toHaveInfo({ selection: [0, 0] });
    await page.mouse.click(...at(60));
    await expect(first(page)).toHaveInfo({ selection: [3, 3] });
    await page.mouse.move(...at(5));
    await page.mouse.down();
    await page.mouse.move(...at(30), { steps: 3 });
    await page.mouse.move(...at(60), { steps: 3 });
    await page.mouse.up();
    await expect(first(page)).toHaveInfo({ selection: [0, 3] });
    // The input lies over the picture, for touches and the windows of input methods.
    const input = await page.locator('[data-ludic-editor]:focus').evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const { a, b } = new DOMMatrix(getComputedStyle(element).transform);
      return { x, y, width, height, angle: Math.atan2(b, a) };
    });
    const box = await first(page).boundingBox();
    for (const side of ['x', 'y', 'width', 'height'] as const) expect(input[side]).toBeCloseTo(box[side], 0);
    expect(Math.abs(input.angle)).toBeCloseTo(radians, 2);
  });

test('two layers that move, one inside the other, both take their fields along', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await act(page, 'right', 'nudge');
  await moving(page);
  expect(apart(await marks(page))).toBeLessThanOrEqual(1);
  expect(apart(await marks(page, 75))).toBeLessThanOrEqual(1);
  await rests(page, 240);
  await expect.poll(async () => (await second(page).boundingBox()).x, { timeout: 8000 }).toBe(260);
  await expect.poll(() => marks(page, 75)).toMatchObject({ pixels: { left: 240, right: 260 }, field: { left: 260 } });
});

test('nothing is left of a layer that goes away while it moves', async ({ page }) => {
  await open(page);
  await act(page, 'slow');
  await first(page).focus();
  await act(page, 'right');
  await moving(page);
  await act(page, 'hide');
  await expect.poll(async () => (await marks(page)).pixels.left).toBeUndefined();
  await expect.poll(async () => (await marks(page)).field.left).toBeUndefined();
  await page.evaluate(() => window.fields.destroy());
  expect(await page.locator('[data-ludic-canvas], [data-ludic-editor]').count()).toBe(0);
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
  await moving(page);
  await first(page).press('End');
  await page.keyboard.type('!');
  await fail();
  await logged('restored', 1);
  // Nothing can be drawn in between, so a field gives up the focus, as with any lost context.
  await first(page).press('End');
  await page.keyboard.type('?');
  // The page finishes what was under way. The new worker takes the next motion.
  await rests(page, 240);
  await act(page, 'left');
  await expect.poll(async () => (await first(page).boundingBox()).x).toBeLessThan(230);
  // After the second failure the page draws, and it moves the field as well.
  await fail();
  await logged('restored', 2);
  await first(page).press('End');
  await page.keyboard.type('.');
  await expect(first(page)).toHaveValue('one!?.');
  // Its focus ring covers part of the mark.
  await second(page).focus();
  await expect
    .poll(async () => marks(page), { timeout: 8000 })
    .toMatchObject({ pixels: { left: 20, right: 40 }, field: { left: 40 } });
});

test('a control over a focused field takes its own presses', async ({ page }) => {
  await open(page);
  await act(page, 'right', 'cover');
  await rests(page, 240);
  await page.mouse.click(260, 35);
  await expect(first(page)).toBeFocused();
  await page.mouse.click(320, 35);
  await expect.poll(() => page.evaluate(() => window.fields.log)).toEqual(['cover']);
});

test('the input of a turned field takes no touches where its region hides it', async ({ page }) => {
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  test.skip(!coarse, 'Only there does the input take the pointer.');
  await open(page);
  await act(page, 'edge');
  // The field goes from 105 to 225, and the region ends at 210.
  await expect.poll(async () => (await first(page).boundingBox()).y, { timeout: 8000 }).toBeCloseTo(105, 0);
  const box = await first(page).boundingBox();
  const x = box.x + box.width / 2;
  await page.mouse.click(x, 150);
  await expect(first(page)).toBeFocused();
  const at = (y: number) =>
    page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.matches('[data-ludic-editor]'), [x, y] as const);
  expect(await at(200)).toBe(true);
  expect(await at(218)).toBe(false);
});
