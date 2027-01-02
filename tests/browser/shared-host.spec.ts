import { control, expect, test, type Page } from '../controls.ts';
import { present } from '../../src/present.ts';
import { decodeScreenshot } from './rendered-pixels.ts';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/browser/shared-host/');
  await page.waitForFunction(() => 'hosting' in window);
});

/** The color on screen near the lower right corner of each canvas, away from its controls. */
async function corners(page: Page, names: readonly string[], inset = 4) {
  const colors: string[] = [];
  const { width, channels, pixels } = decodeScreenshot(await page.screenshot({ scale: 'css', fullPage: true }));
  for (const name of names) {
    const box = present((await page.locator(`canvas[aria-label="${name}"]`).boundingBox()) ?? undefined, name);
    const scroll = await page.evaluate(() => [scrollX, scrollY] as const);
    const x = Math.round(box.x + scroll[0] + box.width - inset);
    const y = Math.round(box.y + scroll[1] + box.height - inset);
    const at = (y * width + x) * channels;
    colors.push([0, 1, 2].map((k) => (pixels[at + k] ?? 0).toString(16).padStart(2, '0')).join(''));
  }
  return colors;
}
const palette = ['ff0000', '00ff00', '0000ff', 'ffff00', 'ff00ff'];
const log = (page: Page) => page.evaluate(() => window.hosting.log);
const press = (page: Page, name: string) => control(page, 'button', { name: `Press ${name}`, exact: true });
const click = (page: Page, name: string) => press(page, name).click();

test('20 roots stay visible on one context, and share shaders, fonts and layout code', async ({ page }) => {
  await page.evaluate(async () => window.hosting.many(20, await window.hosting.host()));
  const names = Array.from({ length: 20 }, (_, i) => `R${i}`);
  await expect.poll(() => corners(page, names)).toEqual(names.map((_, i) => palette[i % 5]));
  expect(await page.evaluate(() => window.hosting.counts)).toMatchObject({
    contexts: 1,
    programs: 1,
    fonts: 1,
    layouts: 1,
  });
  expect(await log(page)).toEqual([]);
});

test('a root of a host shows the same pixels as one with its own context', async ({ page }) => {
  await page.evaluate(async () => {
    const host = await window.hosting.host();
    // A larger neighbor, so that the surface does not have this root's size.
    await window.hosting.open('Big', host, { css: 'width:300px;height:200px' });
    await window.hosting.open('A', host);
  });
  await expect.poll(() => corners(page, ['Big', 'A'])).toEqual(['ff0000', 'ff0000']);
  // The canvas's own pixels. On screen, Chromium scales a 2D canvas and a WebGL canvas to a fractional pixel
  // ratio with roundings that can differ by 1/255.
  const shot = () =>
    page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label="A"]');
      const copy = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      if (!canvas || !copy) throw new Error('Nothing to read');
      const { width, height } = Object.assign(copy.canvas, { width: canvas.width, height: canvas.height });
      // WebGL keeps its picture only until the end of the task that drew it.
      window.hosting.frame('A');
      copy.drawImage(canvas, 0, 0);
      return { width, height, pixels: [...copy.getImageData(0, 0, width, height).data] };
    });
  const shared = await shot();
  await page.reload();
  await page.waitForFunction(() => 'hosting' in window);
  await page.evaluate(async () => {
    await window.hosting.open('Big', undefined, { css: 'width:300px;height:200px' });
    await window.hosting.open('A');
  });
  await expect.poll(() => corners(page, ['Big', 'A'])).toEqual(['ff0000', 'ff0000']);
  expect(shared.pixels.some((value, i) => i % 4 === 0 && value !== 255)).toBe(true);
  expect(await shot()).toEqual(shared);
});

test('an idle root is not drawn or copied again', async ({ page }) => {
  await page.evaluate(async () => window.hosting.many(3, await window.hosting.host()));
  const names = ['R0', 'R1', 'R2'];
  await expect.poll(() => corners(page, names)).toEqual(palette.slice(0, 3));
  const copies = () => page.evaluate(() => window.hosting.counts.copies);
  const settle = async () => {
    let last = -1;
    await expect
      .poll(async () => {
        const before = last;
        last = await copies();
        return last === before;
      })
      .toBe(true);
    return last;
  };
  const rest = await settle();
  await page.waitForTimeout(300);
  expect(await copies()).toBe(rest);
  await page.evaluate(() => window.hosting.act('R1', 'count'));
  await expect.poll(copies).toBeGreaterThan(rest);
  // One root changed. Drawing all three would take at least three copies.
  expect((await settle()) - rest).toBeLessThan(3);
});

test('a root that throws stops alone and keeps its last picture', async ({ page }) => {
  await page.evaluate(async () => window.hosting.many(3, await window.hosting.host()));
  await expect.poll(() => corners(page, ['R0', 'R1', 'R2'])).toEqual(palette.slice(0, 3));
  // Throws while the root draws, after it has cleared the shared surface.
  await page.evaluate(() => window.hosting.during('R1', 'fail'));
  await expect.poll(() => log(page)).toEqual(['R1: R1 cannot draw']);
  await click(page, 'R2');
  await click(page, 'R0');
  await expect.poll(() => log(page)).toEqual(['R1: R1 cannot draw', 'press R2', 'press R0']);
  expect(await corners(page, ['R0', 'R1', 'R2'])).toEqual(palette.slice(0, 3));
});

test('a component that throws takes down only its own root', async ({ page }) => {
  await page.evaluate(async () => window.hosting.many(2, await window.hosting.host()));
  await expect.poll(() => corners(page, ['R0', 'R1'])).toEqual(palette.slice(0, 2));
  await page.evaluate(() => window.hosting.act('R0', 'fail'));
  await expect.poll(() => log(page)).toEqual(['R0: R0 failed']);
  await click(page, 'R1');
  await expect.poll(() => log(page)).toEqual(['R0: R0 failed', 'press R1']);
  expect((await corners(page, ['R1']))[0]).toBe('00ff00');
});

test('destroying a root leaves the shared resources to the others', async ({ page }) => {
  await page.evaluate(async () => window.hosting.many(3, await window.hosting.host()));
  await expect.poll(() => corners(page, ['R0', 'R1', 'R2'])).toEqual(palette.slice(0, 3));
  await page.evaluate(() => {
    window.hosting.destroy('R0');
    window.hosting.act('R1', 'grow');
  });
  await expect(press(page, 'R0')).toHaveCount(0);
  await click(page, 'R1');
  await expect.poll(() => log(page)).toEqual(['press R1']);
  // A later root uses what is already there.
  await page.evaluate(() => window.hosting.open('Late', 0, { color: '#00ffff' }));
  await expect.poll(() => corners(page, ['R1', 'R2', 'Late'])).toEqual(['00ff00', '0000ff', '00ffff']);
  expect(await page.evaluate(() => window.hosting.counts)).toMatchObject({ contexts: 1, programs: 1, fonts: 1 });
});

test('destroying the host stops its roots, frees its context and refuses new roots', async ({ page }) => {
  await page.evaluate(async () => {
    await window.hosting.many(2, await window.hosting.host());
    await window.hosting.open('Other', await window.hosting.host());
  });
  await expect.poll(() => corners(page, ['R0', 'R1', 'Other'])).toEqual(['ff0000', '00ff00', 'ff0000']);
  await page.evaluate(() => {
    window.hosting.destroyHost();
    window.hosting.destroyHost();
    window.hosting.destroy('R0');
  });
  await expect(press(page, 'R0')).toHaveCount(0);
  await expect(press(page, 'R1')).toHaveCount(0);
  expect(await page.evaluate(() => [window.hosting.contextLost(0), window.hosting.contextLost(1)])).toEqual([
    true,
    false,
  ]);
  expect(await page.evaluate(() => window.hosting.refuse({}))).toBe('This host has been destroyed');
  await expect(async () => page.evaluate(() => window.hosting.frame('R1'))).rejects.toThrow('UI has been destroyed');
  await click(page, 'Other');
  await expect.poll(() => log(page)).toEqual(['press Other']);
});

test('a lost context pauses every root on its last picture, and all draw again afterwards', async ({ page }) => {
  await page.evaluate(async () => window.hosting.many(3, await window.hosting.host()));
  await expect.poll(() => corners(page, ['R0', 'R1', 'R2'])).toEqual(palette.slice(0, 3));
  await page.evaluate(() => window.hosting.lose());
  const lost = ['R0 lost', 'R1 lost', 'R2 lost', 'host lost'];
  await expect.poll(() => log(page)).toEqual(lost);
  // A change and a new root wait.
  await page.evaluate(async () => {
    window.hosting.act('R0', 'grow');
    await window.hosting.open('Late', 0, { color: '#00ffff' });
  });
  await page.waitForTimeout(200);
  expect(await corners(page, ['R0', 'R1', 'R2'])).toEqual(palette.slice(0, 3));
  await expect(press(page, 'R1')).toBeDisabled();
  await page.evaluate(() => window.hosting.restore());
  await expect
    .poll(() => log(page))
    .toEqual([...lost, 'R0 restored', 'R1 restored', 'R2 restored', 'Late restored', 'host restored']);
  await expect.poll(() => corners(page, ['R0', 'R1', 'R2', 'Late'])).toEqual([...palette.slice(0, 3), '00ffff']);
  // The change made meanwhile shows: this point is white only after growing.
  await expect
    .poll(async () => {
      const { width, channels, pixels } = decodeScreenshot(await page.screenshot({ scale: 'css' }));
      return [...pixels.subarray((10 * width + 30) * channels, (10 * width + 30) * channels + 3)];
    })
    .toEqual([255, 255, 255]);
  await click(page, 'R2');
  await expect.poll(async () => (await log(page)).at(-1)).toBe('press R2');
  expect(await page.evaluate(() => window.hosting.counts)).toMatchObject({ contexts: 1, programs: 2, fonts: 2 });
});

test('input, focus and text stay with their root', async ({ page }) => {
  await page.evaluate(async () => window.hosting.many(2, await window.hosting.host()));
  const field = (name: string) => control(page, 'textbox', { name: `Field ${name}` });
  await field('R0').click();
  await page.keyboard.type('one');
  await expect(field('R0')).toBeFocused();
  await field('R1').click();
  await page.keyboard.type('two');
  await expect(field('R1')).toBeFocused();
  await expect(field('R0')).toHaveValue('one');
  await expect(field('R1')).toHaveValue('two');
  await click(page, 'R1');
  // Copying the first pictures out of the shared canvas can be slow on a busy machine, which is another test's subject.
  const rest = async () => (await log(page)).filter((entry) => !entry.startsWith('slow '));
  await expect.poll(rest).toEqual(['press R1']);
});

test('the input of a focused field follows a canvas that moves', async ({ page }) => {
  await page.evaluate(async () => window.hosting.many(2, await window.hosting.host()));
  const offset = () =>
    page.evaluate(() => {
      const canvas = document.querySelector('canvas[aria-label="R1"]')?.getBoundingClientRect();
      const field = document.querySelector('input[aria-label="Field R1"]')?.getBoundingClientRect();
      return (field?.x ?? NaN) - (canvas?.x ?? NaN);
    });
  await control(page, 'textbox', { name: 'Field R1' }).focus();
  await expect.poll(offset).toBe(0);
  // The pointer would wake the root if the canvas left it.
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLElement>('canvas[aria-label="R1"]');
    if (canvas) canvas.style.cssText += 'position:relative;left:30px';
  });
  await page.waitForTimeout(100);
  await expect.poll(offset).toBe(0);
});

test('a browser-scrolled region works next to other roots', async ({ page }) => {
  await page.evaluate(async () => {
    const host = await window.hosting.host();
    await window.hosting.open('Plain', host, { css: 'width:200px;height:160px' });
    await window.hosting.open('Region', host, { scene: 'region', color: '#00ff00' }, { scrollMode: 'native' });
    await window.hosting.open('Picture', host, { scene: 'image' });
  });
  // Rows of 40 pixels: the region shows a colored row, then a white one.
  await expect.poll(() => corners(page, ['Plain', 'Region', 'Picture'], 20)).toEqual(['ff0000', 'ffffff', '00ffff']);
  await expect(page.locator('[data-ludic-scroll-tile]').first()).toBeAttached();
  await page.locator('[data-ludic-scroll]').evaluate((element) => {
    const scroller = [element, ...element.querySelectorAll('*')].find((el) => el.scrollHeight > el.clientHeight + 1);
    scroller?.scrollTo(0, 40);
  });
  await expect.poll(() => corners(page, ['Plain', 'Region', 'Picture'], 20)).toEqual(['ff0000', '00ff00', '00ffff']);
  expect(await log(page)).toEqual([]);
});

test('a slow root is reported by name', async ({ page }) => {
  await page.evaluate(async () => window.hosting.many(3, await window.hosting.host()));
  await expect.poll(() => corners(page, ['R0', 'R1', 'R2'])).toEqual(palette.slice(0, 3));
  await page.evaluate(() => {
    window.hosting.log.length = 0;
    window.hosting.during('R1', 'wait');
  });
  await expect.poll(() => log(page)).toContain('slow R1');
  expect(new Set(await log(page))).toEqual(new Set(['slow R1']));
});

test('one root cannot draw inside the frame of another', async ({ page }) => {
  await page.evaluate(async () => window.hosting.many(2, await window.hosting.host()));
  await expect.poll(() => corners(page, ['R0', 'R1'])).toEqual(palette.slice(0, 2));
  await page.evaluate(() => window.hosting.during('R0', { frame: 'R1' }));
  await expect.poll(() => log(page)).toContain('Error: "R1" cannot draw while "R0" of the same host is drawing');
  await expect.poll(async () => (await corners(page, ['R1']))[0]).toBe('00ff00');
});

test('options that a host cannot honor are errors', async ({ page }) => {
  await page.evaluate(() => window.hosting.host());
  const refuse = (options: Record<string, unknown>) =>
    page.evaluate((options) => window.hosting.refuse(options), options);
  expect(await refuse({ compositor: true })).toContain('cannot use a host');
  expect(await refuse({ renderer: 'webgpu' })).toContain('cannot use WebGPU');
  expect(await refuse({ renderer: 'webgl2' })).toContain('share renderer: set it in createUIHost');
  expect(await refuse({ fonts: [] })).toContain('share fonts');
  expect(await refuse({ layout: 'x.wasm' })).toContain('share layout');
  expect(await refuse({ host: {} })).toContain('must come from createUIHost');
  expect(await page.evaluate(() => window.hosting.refuse({ context: {} }))).toContain('cannot use a supplied one');
  await expect(page.evaluate(() => window.hosting.host({ fonts: [] }))).rejects.toThrow('between one and four');
});
