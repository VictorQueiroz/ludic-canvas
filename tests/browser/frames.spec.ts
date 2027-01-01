import { control, expect, test, type Page } from '../controls.ts';

const surface = { x: 0, y: 0, width: 360, height: 300 };
const shot = (page: Page) => page.screenshot({ clip: surface });
const count = async (page: Page) => Number.parseInt(await page.locator('output').innerText());
/** Waits until the root asks for nothing more, then checks that it was right: another frame draws the same. */
async function settled(page: Page) {
  let last = -1;
  await expect
    .poll(
      async () => {
        const [drawn = '', state] = (await page.locator('output').innerText()).split(' ');
        const still = state === 'idle' && Number(drawn) === last;
        last = Number(drawn);
        return still;
      },
      // Longer than a scroll thumb rests before it asks for the frames in which it fades.
      { intervals: [650] },
    )
    .toBe(true);
  const before = await shot(page);
  // A synthetic click brings no pointer, focus or other input to the canvas.
  await page.getByRole('button', { name: 'force' }).dispatchEvent('click');
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect((await shot(page)).equals(before)).toBe(true);
  return before;
}
const act = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).dispatchEvent('click');

for (const [name, query] of [
  ['canvas scrolling', 'scroll=canvas'],
  ['native scrolling', 'scroll=native'],
  ['the automatic loop', 'scroll=canvas&automatic'],
] as const) {
  test.describe(`${name}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.goto(`/tests/browser/frames/?${query}`);
      await expect(control(page, 'button', { name: 'Target' })).toBeAttached();
      await settled(page);
    });

    test('an unchanged root needs no frames', async ({ page }) => {
      const drawn = await count(page);
      await page.waitForTimeout(400);
      expect(await count(page)).toBe(drawn);
    });

    for (const name of ['update', 'exit', 'image', 'live', 'value', 'snap', 'theme', 'scale', 'scroll', 'focus'])
      test(`${name} asks for the frames that show it`, async ({ page }) => {
        const before = await shot(page);
        await act(page, name);
        await expect.poll(async () => (await shot(page)).equals(before)).toBe(false);
        await settled(page);
      });

    test('a scroll thumb that rests before it fades needs no frames', async ({ page }) => {
      test.skip(query.includes('native'), 'The browser draws that thumb');
      const before = await count(page);
      // Count in the page, so that a slow test runner cannot miss the rest.
      const drawn = page.evaluate(async () => {
        const read = () => Number.parseInt(document.querySelector('output')?.textContent ?? '');
        const first = read();
        while (read() === first) await new Promise(requestAnimationFrame);
        const start = performance.now();
        const shown = read();
        while (performance.now() - start < 350) await new Promise(requestAnimationFrame);
        return read() - shown;
      });
      await act(page, 'scroll');
      expect(await drawn).toBeLessThan(4);
      const resting = await shot(page);
      expect((await settled(page)).equals(resting)).toBe(false);
      expect(await count(page)).toBeGreaterThan(before + 5);
    });

    test('a text field follows a canvas that moves', async ({ page }) => {
      test.skip(!query.includes('automatic'), 'The application asks for this frame itself');
      const offset = () =>
        page.evaluate(() => {
          const canvas = document.querySelector('canvas')?.getBoundingClientRect();
          const field = document.querySelector('input')?.getBoundingClientRect();
          return [(field?.x ?? NaN) - (canvas?.x ?? 0), (field?.y ?? NaN) - (canvas?.y ?? 0)].map(Math.round);
        });
      // A canvas that leaves the pointer wakes the root by that alone.
      await page.mouse.move(700, 290);
      await settled(page);
      const before = await offset();
      await act(page, 'move');
      await page.waitForTimeout(100);
      await expect.poll(offset).toEqual(before);
      await settled(page);
    });

    test('hover and wheel input are drawn until they rest', async ({ page, isMobile }) => {
      test.skip(isMobile, 'Uses a mouse');
      const before = await shot(page);
      await page.mouse.move(40, 15);
      await expect.poll(async () => (await shot(page)).equals(before)).toBe(false);
      const hovered = await settled(page);
      await page.mouse.move(60, 230);
      await page.mouse.wheel(0, 60);
      await expect.poll(async () => (await shot(page)).equals(hovered)).toBe(false);
      await settled(page);
    });

    test('a resized canvas is drawn at its new size', async ({ page }) => {
      await act(page, 'resize');
      await expect.poll(() => page.locator('canvas').first().getAttribute('width')).not.toBeNull();
      const density = await page.evaluate(() => Math.min(2, devicePixelRatio));
      await expect(page.locator('canvas').first()).toHaveAttribute('width', String(Math.round(300 * density)));
      await settled(page);
    });
  });
}
