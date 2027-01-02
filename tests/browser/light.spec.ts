import { control, expect, test, type Page } from '../controls.ts';
import { decodeScreenshot } from './rendered-pixels.ts';
import { present } from '../../src/present.ts';
import { webgpuArgs } from './graphics-args.ts';

test.skip(({ browserName }) => browserName !== 'chromium', 'Uses Chromium software adapters');
test.use({
  launchOptions: {
    args: webgpuArgs,
  },
});
for (const backend of ['webgl1', 'webgl2', 'webgpu']) {
  for (const scale of [1, 2]) {
    test.describe(backend + ' at ' + scale, () => {
      test.use({ deviceScaleFactor: scale });
      test('clips inner light, feathers edges and follows the pointer after moving and leaving', async ({
        page,
      }, info) => {
        test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto('/tests/browser/light/?backend=' + backend);
        await expect(page.locator('output')).toHaveText(backend);
        const paint = async () => {
          await page.evaluate(() => window.paintLight());
          const { pixels, width, channels } = decodeScreenshot(
            await page.screenshot({ clip: { x: 0, y: 0, width: 340, height: 160 }, scale: 'device' }),
          );
          return (x: number, y: number, c = 0) =>
            present(pixels[(Math.floor(y * scale) * width + Math.floor(x * scale)) * channels + c], 'pixels entry');
        };
        const pixel = await paint();
        expect(pixel(50, 138)).toBeGreaterThan(245);
        expect(Math.abs(pixel(70, 138) - 128)).toBeLessThan(9);
        expect(Math.abs(pixel(50, 148) - 128)).toBeLessThan(9);
        expect(pixel(84, 155)).toBe(0);
        expect(pixel(50, 46)).toBeGreaterThan(246);
        expect(pixel(60, 46)).toBeGreaterThan(175);
        expect(pixel(60, 46)).toBeLessThan(205);
        expect(pixel(82, 86)).toBeCloseTo(102, -1);
        expect(pixel(82, 109)).toBeLessThan(45);
        expect(pixel(82, 114, 1)).toBeGreaterThan(246);
        expect(pixel(126, 19, 1)).toBe(0);
        expect(pixel(154, 46, 1)).toBeGreaterThan(246);
        expect(pixel(205, 98, 1)).toBeCloseTo(128, -1);
        expect(pixel(280, 54)).toBeCloseTo(26, -1);
        await page.mouse.move(280, 54);
        expect((await paint())(280, 54)).toBeGreaterThan(246);
        await page.mouse.move(324, 54);
        const moved = await paint();
        expect(moved(324, 54)).toBeGreaterThan(246);
        expect(moved(280, 54)).toBeLessThan(32);
        expect(moved(331, 54)).toBe(0);
        await page.mouse.move(380, 54);
        expect((await paint())(324, 54)).toBeCloseTo(26, -1);
        expect(errors).toEqual([]);
      });
    });
  }
}

function sampleLight(page: Page) {
  // A clipped screenshot can move the OS pointer out of a headed browser
  // and interrupt capture. Read the actual fragment in the same paint task.
  return (x: number, y: number) =>
    page.evaluate(
      ({ x, y }) => {
        window.paintLight();
        const canvas = document.querySelector('canvas');
        if (!canvas) throw new Error('Missing canvas');
        const gl = canvas.getContext('webgl');
        if (!gl) throw new Error('Missing webgl context');
        const pixel = new Uint8Array(4);
        gl.readPixels(
          Math.floor((x * canvas.width) / canvas.clientWidth),
          canvas.height - 1 - Math.floor((y * canvas.height) / canvas.clientHeight),
          1,
          1,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          pixel,
        );
        return pixel[0] ?? NaN;
      },
      { x, y },
    );
}

test('pointer lighting follows text fields, whose selection drags are their own', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
  await page.goto('/tests/browser/light/?backend=webgl1&editors');
  await expect(page.locator('output')).toHaveText('webgl1');
  const light = sampleLight(page);
  for (const [label, y] of [
    ['Name', 40],
    ['Notes', 90],
  ] as const) {
    const field = control(page, 'textbox', { name: label });
    await expect(field).toBeVisible();
    await page.mouse.move(290, y);
    await page.mouse.move(313, y);
    expect(await light(313, y)).toBeGreaterThan(246);
    expect(await light(290, y)).toBeLessThan(90);
    const moves = await page.evaluate(() => window.canvasMoves());
    await page.mouse.down();
    await page.mouse.move(290, y, { steps: 3 });
    expect(await light(313, y)).toBeLessThan(90);
    await page.mouse.move(313, y);
    expect(await light(313, y)).toBeGreaterThan(246);
    await page.mouse.up();
    expect(await page.evaluate(() => window.canvasMoves())).toBe(moves);
    await expect(field).toBeFocused();
    await field.press('ControlOrMeta+a');
    await expect(field).toHaveInfo({ selection: [0, 3] });
  }
  await page.mouse.move(390, 90);
  expect(await light(313, 90)).toBeCloseTo(26, -1);
});

test.describe('with a finger', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('pointer lighting follows what touches the input of a focused field', async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
    await page.goto('/tests/browser/light/?backend=webgl1&editors');
    await expect(page.locator('output')).toHaveText('webgl1');
    const light = sampleLight(page);
    for (const [label, y] of [
      ['Name', 40],
      ['Notes', 90],
    ] as const) {
      await control(page, 'textbox', { name: label }).focus();
      const input = page.locator('[data-ludic-editor]:focus');
      const touch = { pointerId: 9, pointerType: 'touch', isPrimary: true, buttons: 1, bubbles: true };
      await input.dispatchEvent('pointerdown', { ...touch, clientX: 290, clientY: y });
      expect(await light(313, y)).toBeLessThan(90);
      await input.dispatchEvent('pointermove', { ...touch, clientX: 313, clientY: y });
      expect(await light(313, y)).toBeGreaterThan(246);
      await input.dispatchEvent('pointercancel', { ...touch, buttons: 0, clientX: 313, clientY: y });
      expect(await light(313, y)).toBeCloseTo(26, -1);
    }
  });
});

test('selection capture moves the light without dispatching a canvas drag', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
  await page.goto('/tests/browser/light/?backend=webgl1&selectable');
  await expect(page.locator('output')).toHaveText('webgl1');
  const light = sampleLight(page);
  const moves = () => page.evaluate(() => window.canvasMoves());
  await page.mouse.move(236, 24);
  const before = await moves();
  await page.mouse.down();
  await page.mouse.move(312, 84);
  await expect.poll(() => page.evaluate(() => window.selected())).toBe('Select me');
  expect(await light(312, 84)).toBeGreaterThan(246);
  await page.mouse.move(265, 84);
  expect(await light(265, 84)).toBeGreaterThan(246);
  expect(await light(312, 84)).toBeLessThan(32);
  await page.mouse.up();
  expect(await light(265, 84)).toBeGreaterThan(246);
  expect(await moves()).toBe(before);
  await page.mouse.move(304, 84);
  expect(await light(304, 84)).toBeGreaterThan(246);
  await page.mouse.move(390, 84);
  expect(await light(304, 84)).toBeCloseTo(26, -1);
});

test('losing focus or visibility clears native editor and canvas pointer lighting', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'Uses Chromium software adapters');
  await page.goto('/tests/browser/light/?backend=webgl1&editors');
  await expect(page.locator('output')).toHaveText('webgl1');
  const light = sampleLight(page);
  for (const y of [40, 90]) {
    await page.mouse.move(313, y);
    expect(await light(313, y)).toBeGreaterThan(246);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    expect(await light(313, y)).toBeCloseTo(26, -1);
    await page.mouse.move(309, y);
    expect(await light(309, y)).toBeGreaterThan(246);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      try {
        document.dispatchEvent(new Event('visibilitychange'));
      } finally {
        Reflect.deleteProperty(document, 'hidden');
      }
    });
    expect(await light(309, y)).toBeCloseTo(26, -1);
  }
  await page.mouse.move(326, 90);
  expect(await light(326, 90)).toBeGreaterThan(246);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  expect(await light(326, 90)).toBeCloseTo(26, -1);
});

test('touch selection handles carry a paint-only sample until release or cancellation', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'Trusted touch injection uses Chromium CDP');
  await page.goto('/tests/browser/light/?backend=webgl1&selectable');
  await expect(page.locator('output')).toHaveText('webgl1');
  const light = sampleLight(page);
  const cdp = await page.context().newCDPSession(page);
  const start = (x: number, y: number) =>
    cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 7 }] });
  const end = (type: 'touchCancel' | 'touchEnd') => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [] });
  try {
    await start(253, 24);
    await expect.poll(() => page.evaluate(() => window.selected())).toBe('Select');
    await end('touchEnd');
    const moves = await page.evaluate(() => window.canvasMoves());
    for (const [endpoint, x, finish] of [
      ['focus', 310, 'touchEnd'],
      ['anchor', 256, 'touchCancel'],
      ['focus', 299, 'blur'],
    ] as const) {
      const handle = page.locator('[data-ludic-selection-handle="' + endpoint + '"]');
      await expect(handle).toBeVisible();
      const box = present(await handle.boundingBox(), 'bounding box');
      await start(box.x + 10, box.y + 10);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 87, id: 7 }] });
      expect(await light(x, 87)).toBeGreaterThan(246);
      if (finish === 'blur') {
        await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        expect(await light(x, 87)).toBeCloseTo(26, -1);
        await end('touchCancel');
      } else await end(finish);
      expect(await light(x, 87)).toBeCloseTo(26, -1);
    }
    expect(await page.evaluate(() => window.canvasMoves())).toBe(moves);
  } finally {
    await cdp.detach();
  }
});
test('active touches across canvas and native fields take precedence over mouse hover until release', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium', 'Trusted touch injection uses Chromium CDP');
  await page.goto('/tests/browser/light/?backend=webgl1&editors');
  await expect(page.locator('output')).toHaveText('webgl1');
  const light = sampleLight(page);
  const cdp = await page.context().newCDPSession(page);
  const moves = () => page.evaluate(() => window.canvasMoves());
  try {
    for (const [mouseX, mouseY, x, y, finish] of [
      [326, 40, 303, 90, 'touchCancel'],
      [326, 90, 303, 40, 'touchEnd'],
      [303, 40, 326, 90, 'touchCancel'],
      [303, 90, 303, 40, 'touchCancel'],
    ] as const) {
      await page.mouse.move(mouseX, mouseY);
      expect(await light(mouseX, mouseY)).toBeGreaterThan(246);
      const before = await moves();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 17 }] });
      expect(await light(x, y), 'active touch at ' + x + ',' + y).toBeGreaterThan(246);
      expect(await light(mouseX, mouseY)).toBeLessThan(40);
      expect(await moves()).toBe(before);
      await page.mouse.move(mouseX, mouseY + 6);
      expect(await light(x, y), 'hover during capture').toBeGreaterThan(246);
      await cdp.send('Input.dispatchTouchEvent', { type: finish, touchPoints: [] });
      expect(await light(mouseX, mouseY + 6), 'resume hover').toBeGreaterThan(246);
    }
  } finally {
    await cdp.detach();
  }
});

test('an editor touch and a captured mouse selection share one lighting clock without sharing gestures', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium', 'Trusted touch injection uses Chromium CDP');
  await page.goto('/tests/browser/light/?backend=webgl1&editors&selectable');
  await expect(page.locator('output')).toHaveText('webgl1');
  const light = sampleLight(page);
  const cdp = await page.context().newCDPSession(page);
  try {
    const editor = control(page, 'textbox', { name: 'Name' });
    const box = present(await editor.boundingBox(), 'bounding box');
    const y = Math.round(box.y + box.height / 2);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 300, y, id: 5 }] });
    expect(await light(300, y)).toBeGreaterThan(246);
    await page.mouse.move(236, 24);
    const moves = await page.evaluate(() => window.canvasMoves());
    await page.mouse.down();
    await page.mouse.move(265, 84);
    expect(await light(265, 84)).toBeGreaterThan(246);
    expect(await page.evaluate(() => window.canvasMoves())).toBe(moves);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 307, y, id: 5 }] });
    await expect.poll(() => light(307, y)).toBeGreaterThan(246);
    expect(await light(265, 84)).toBeLessThan(40);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    expect(await light(265, 84)).toBeGreaterThan(246);
    await page.mouse.move(306, 92);
    expect(await light(306, 92)).toBeGreaterThan(246);
    await page.mouse.up();
    expect(await page.evaluate(() => window.selected())).toBe('Select me');
  } finally {
    await cdp.detach();
  }
});
