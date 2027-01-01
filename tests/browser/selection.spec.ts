import { expect, test, type Page } from '@playwright/test';
import type { ScrollHandle, UIRoot } from '../../src/index.ts';
import { present } from '../../src/present.ts';

async function point(page: Page, id = 'one', x = 35, y = 76) {
  const box = present(await page.locator(`#${id}`).boundingBox(), 'bounding box');
  return { x: box.x + x, y: box.y + y };
}
async function selected(page: Page) {
  return page.evaluate(() => getSelection()?.toString() ?? '');
}
async function textPoint(page: Page, name: string, x = 10) {
  const geometry = await page.evaluate((name) => window.demoBox(`one:${name}`), name);
  return point(page, 'one', geometry.x + x, geometry.y + Math.min(10, geometry.height / 2));
}
declare global {
  interface Window {
    /** Checked access to the demo's records; each throws when the entry is missing. */
    demoRoot(index?: number): UIRoot;
    demoSelection(index?: number): NonNullable<UIRoot['selection']>;
    demoScroll(name: string): ScrollHandle;
    demoBox(name: string): Window['selectionDemo']['boxes'][string];
    dragPointer: number;
    hintPointer: number;
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.demoRoot = (index = 0) => {
      const root = window.selectionDemo.roots[index];
      if (!root) throw new Error(`Missing demo root ${index}`);
      return root;
    };
    window.demoSelection = (index) => {
      const { selection } = window.demoRoot(index);
      if (!selection) throw new Error('The demo root has no selection controller');
      return selection;
    };
    window.demoScroll = (name) => {
      const scroll = window.selectionDemo.scrolls[name];
      if (!scroll) throw new Error(`Missing demo scroll handle ${name}`);
      return scroll;
    };
    window.demoBox = (name) => {
      const box = window.selectionDemo.boxes[name];
      if (!box) throw new Error(`Missing demo box ${name}`);
      return box;
    };
  });
  await page.goto('/tests/browser/selection/');
  await page.waitForFunction(() => window.selectionDemo?.ready);
});
test.afterEach(async ({ page }) => {
  await page.evaluate(() => {
    for (const root of window.selectionDemo?.roots ?? []) root.destroy();
  });
});

test('rendered text supports word, paragraph, directional drag and copy', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mouse gestures are qualified on desktop; touch has a separate contract.');
  const p = await point(page);
  await page.mouse.dblclick(p.x, p.y);
  await expect.poll(() => selected(page)).toBe('Alpha');
  const copy = await page.evaluate(() => {
    const data = new DataTransfer();
    const event = new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true });
    const canvas = document.querySelector('canvas');
    if (!canvas) throw new Error('Missing canvas');
    canvas.dispatchEvent(event);
    return { text: event.clipboardData?.getData('text/plain'), prevented: event.defaultPrevented };
  });
  expect(copy).toEqual({ text: 'Alpha', prevented: true });
  await page.keyboard.press('Escape');
  await page.mouse.click(p.x + 35, p.y, { clickCount: 3 });
  await expect.poll(() => selected(page)).toContain('Alpha bravo charlie.');
  await page.keyboard.press('Escape');
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 170, p.y, { steps: 12 });
  await expect.poll(() => selected(page)).not.toBe('');
  await page.mouse.move(p.x - 9, p.y, { steps: 12 });
  await page.mouse.up();
  expect((await selected(page)).length).toBeLessThan(8);
});

test('select all is root-local, excludes controls and opt-outs, and cleans up', async ({ page }) => {
  await page.locator('#one').focus();
  await page.keyboard.press('ControlOrMeta+a');
  const text = await selected(page);
  expect(text).toContain('Selectable canvas text');
  expect(text.match(/Selectable canvas text/g)).toHaveLength(1);
  expect(text).not.toContain('This note opts out');
  expect(text).not.toContain('Native editing');
  expect(text).not.toContain('Replace the first paragraph');
  await page.evaluate(() => window.demoRoot().destroy());
  await expect.poll(() => selected(page)).toBe('');
  expect(await page.locator('[data-ludic-text-selection]').count()).toBe(1);
  await page.locator('#two').focus();
  await page.keyboard.press('ControlOrMeta+a');
  expect(await selected(page)).toContain('Alpha');
});

test('native editors retain their own select-all and clipboard behavior', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: 'one editor', exact: true });
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+a');
  expect(
    await editor.evaluate((e: HTMLInputElement) => e.value.slice(e.selectionStart ?? NaN, e.selectionEnd ?? NaN)),
  ).toBe('Native editing keeps its own selection');
});

test('Shift click extends across Text elements and selection policies are respected', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Uses mouse gestures.');
  const start = await textPoint(page, 'first', 1),
    end = await textPoint(page, 'second', 60);
  await page.mouse.click(start.x, start.y);
  await page.keyboard.down('Shift');
  await page.mouse.click(end.x, end.y);
  await page.keyboard.up('Shift');
  await expect.poll(() => selected(page)).toContain('across these words.\nA second');
  const none = await textPoint(page, 'none');
  await page.mouse.dblclick(none.x, none.y);
  expect(await selected(page)).toBe('');
  const all = await textPoint(page, 'all');
  await page.mouse.click(all.x, all.y);
  await expect.poll(() => selected(page)).toBe('Select this whole reference: LC-2048');
});

test('context actions offer Select all before a range exists', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Uses the secondary mouse button.');
  const p = await textPoint(page, 'first');
  await page.mouse.click(p.x, p.y, { button: 'right' });
  const menu = page.getByRole('menu', { name: 'Text selection' });
  await expect(menu.getByRole('menuitem', { name: 'Copy' })).toBeDisabled();
  await menu.getByRole('menuitem', { name: 'Select all' }).click();
  await expect.poll(() => selected(page)).toContain('Alpha');
  await expect(menu).toHaveCount(0);
});

test('Escape is consumed only while an unselected menu is open', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Uses the secondary mouse button.');
  const p = await textPoint(page, 'first');
  const canvas = page.locator('#one');
  await canvas.focus();
  await page.mouse.click(p.x, p.y, { button: 'right' });
  const menu = page.getByRole('menu', { name: 'Text selection' });
  await expect(menu).toBeVisible();
  await expect(canvas).toBeFocused();
  const escape = () =>
    canvas.evaluate((el) =>
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
    );
  expect(await escape()).toBe(false);
  await expect(menu).toHaveCount(0);
  await expect(canvas).toBeFocused();
  expect(await escape()).toBe(true);
  expect(await selected(page)).toBe('');
});

test('context keyboard navigation skips disabled actions and keeps focus local', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Uses the secondary mouse button.');
  const p = await textPoint(page, 'first');
  const canvas = page.locator('#one');
  const menu = page.getByRole('menu', { name: 'Text selection' });
  await page.mouse.click(p.x, p.y, { button: 'right' });
  const all = menu.getByRole('menuitem', { name: 'Select all' });
  await expect(all).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(all).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(canvas).toBeFocused();
  await page.mouse.click(p.x, p.y, { button: 'right' });
  await expect(all).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await expect(all).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(canvas).toBeFocused();
  await expect.poll(() => selected(page)).toContain('Alpha');
});

test('unselected menus do not outlive focus or page activity', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Uses the secondary mouse button.');
  const p = await textPoint(page, 'first');
  const menu = page.getByRole('menu', { name: 'Text selection' });
  for (const dismiss of ['other root', 'blur', 'Tab']) {
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await expect(menu).toBeVisible();
    if (dismiss === 'other root') await page.locator('#two').focus();
    else if (dismiss === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    else await page.keyboard.press('Tab');
    await expect(menu).toHaveCount(0);
  }
});

test('a tap outside an unselected menu dismisses it without starting a selection', async ({
  page,
  isMobile,
  browserName,
}) => {
  test.skip(browserName !== 'chromium' || isMobile, 'Hybrid mouse and touch input uses Chromium CDP.');
  const p = await textPoint(page, 'first');
  await page.mouse.click(p.x + 90, p.y, { button: 'right' });
  const menu = page.getByRole('menu', { name: 'Text selection' });
  await expect(menu).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 8 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(menu).toHaveCount(0);
    expect(await selected(page)).toBe('');
  } finally {
    await cdp.detach();
  }
});

test('blank canvas and touch suppress browser callouts only on selection-enabled roots', async ({ page }) => {
  await page.goto('/tests/browser/selection/?customSelection');
  await page.waitForFunction(() => window.selectionDemo?.ready);
  const p = await textPoint(page, 'first');
  const prevented = await page.evaluate((p) => {
    function request(id: string, pointerType: string, clientX: number, clientY: number) {
      const canvas = document.getElementById(id);
      if (!canvas) throw new Error('Missing element');
      return !canvas.dispatchEvent(
        new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType, clientX, clientY }),
      );
    }
    const rect = document.getElementById('one')?.getBoundingClientRect();
    if (!rect) throw new Error('Missing #one');
    return [
      request('one', 'mouse', rect.left + 505, rect.top + 20),
      request('one', 'touch', p.x, p.y),
      request('two', 'mouse', p.x, p.y),
    ];
  }, p);
  expect(prevented).toEqual([true, true, false]);
  await expect(page.getByRole('menu', { name: 'Text selection' })).toHaveCount(0);
});

test('replacing selected content cancels stale ranges and context menus', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Uses mouse gestures.');
  const p = await textPoint(page, 'first');
  await page.mouse.dblclick(p.x, p.y);
  await page.mouse.click(p.x, p.y, { button: 'right' });
  await expect(page.getByRole('menu', { name: 'Text selection' })).toBeVisible();
  await page
    .getByRole('button', { name: 'one replace text', exact: true })
    .evaluate((element: HTMLButtonElement) => element.click());
  await expect.poll(() => selected(page)).toBe('');
  await expect(page.getByRole('menu', { name: 'Text selection' })).toHaveCount(0);
});

test('dragging at a scroll edge advances only the owning root', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Uses mouse selection; touch panning is covered separately.');
  const geometry = await page.evaluate(() => window.demoBox('one:scroll'));
  const start = await point(page, 'one', geometry.x + 30, geometry.y + 20);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 80, start.y + geometry.height, { steps: 8 });
  await expect.poll(() => page.evaluate(() => window.demoScroll('one').getSnapshot().offset)).toBeGreaterThan(0);
  await page.mouse.up();
  expect(await page.evaluate(() => window.demoScroll('two').getSnapshot().offset)).toBe(0);
  expect(await selected(page)).toContain('Log');
});

test('long press creates root-owned touch handles and cancellation releases them', async ({ page, browserName }) => {
  test.skip(
    browserName !== 'chromium',
    'Trusted touch injection uses Chromium CDP; other engines require device qualification.',
  );
  const p = await textPoint(page, 'first');
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 19 }] });
    await expect(page.locator('[data-ludic-selection-handle]')).toHaveCount(2);
    await expect(page.getByRole('menuitem', { name: 'Copy', exact: true })).toBeVisible();
  } finally {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  }
  await page.getByRole('menuitem', { name: 'Select all', exact: true }).click();
  await expect.poll(() => selected(page)).toContain('Selectable canvas text');
  await expect(page.locator('[data-ludic-selection-handle]')).toHaveCount(2);
  await page.evaluate(() => window.demoRoot().destroy());
  await expect(page.locator('[data-ludic-selection-handle]')).toHaveCount(0);
  await expect(page.locator('[data-ludic-selection-menu]')).toHaveCount(0);
});

test('native scroll tiles retain selection and selectable text occupies UI input', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Uses mouse gestures.');
  await page.goto('/tests/browser/selection/?scroll=native');
  await page.waitForFunction(
    () => window.selectionDemo?.ready && window.demoScroll('one').getSnapshot().mode === 'native',
  );
  const geometry = await page.evaluate(() => window.demoBox('one:scroll'));
  const p = await point(page, 'one', geometry.x + 25, geometry.y + 20);
  // Check actual cached tile pixels, not just the browser's clipboard proxy.
  const highlighted = () =>
    page.locator('section:has(#one) [data-ludic-scroll-tile="0"]').evaluate((tile: HTMLCanvasElement) => {
      const context = tile.getContext('2d');
      if (!context) throw new Error('Missing 2d context');
      const pixels = context.getImageData(0, 0, 100, 70).data;
      for (let i = 0; i < pixels.length; i += 4) {
        if (
          Math.abs((pixels[i] ?? NaN) - 41) <= 2 &&
          Math.abs((pixels[i + 1] ?? NaN) - 92) <= 2 &&
          Math.abs((pixels[i + 2] ?? NaN) - 191) <= 2
        )
          return true;
      }
      return false;
    });
  expect(await highlighted()).toBe(false);
  await page.mouse.dblclick(p.x, p.y);
  await expect.poll(() => selected(page)).toBe('Log');
  await expect.poll(highlighted).toBe(true);
  // Use an exact offset on native viewports that snap to 0.8 CSS pixel steps.
  await page.evaluate(() => window.demoScroll('one').scrollTo(72));
  await expect.poll(() => page.evaluate(() => window.demoScroll('one').getSnapshot().offset)).toBe(72);
  expect(await selected(page)).toBe('Log');
  await expect.poll(highlighted).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(() => selected(page)).toBe('');
  await expect.poll(highlighted).toBe(false);
  const first = await textPoint(page, 'first');
  expect(await page.evaluate((p) => window.demoRoot().isPointerOverUI({ clientX: p.x, clientY: p.y }), first)).toBe(
    true,
  );
});

test('browser Copy command writes the selected text to the clipboard', async ({ page, browserName, context }) => {
  test.skip(browserName !== 'chromium', 'Clipboard permission automation is Chromium-specific.');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('#one').focus();
  await page.keyboard.press('ControlOrMeta+a');
  const text = await selected(page);
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
});

test('suspended roots stop claiming and selecting text without another paint', async ({ page }) => {
  const p = await point(page);
  const occupied = () => page.evaluate(({ x, y }) => window.demoRoot().isPointerOverUI({ clientX: x, clientY: y }), p);
  expect(await occupied()).toBe(true);
  await page
    .locator('#one')
    .evaluate((canvas) => canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true })));
  expect(await occupied()).toBe(false);
  await page.mouse.dblclick(p.x, p.y);
  expect(await selected(page)).toBe('');
});

for (const [name, x, y, expected] of [
  ['paint order', 10, 20, 'Front'],
  ['right half of final character', 22, 120, 'W'],
] as const) {
  test('word selection uses ' + name, async ({ page, isMobile }) => {
    test.skip(isMobile, 'Mouse double click');
    await page.evaluate(() => window.renderHits(window.demoRoot()));
    await page.waitForFunction(() => window.hitsReady);
    const hit = await point(page, 'one', x, y);
    await page.mouse.dblclick(hit.x, hit.y);
    expect(await selected(page)).toBe(expected);
  });
}

test('appending unrelated text preserves a selected word', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mouse selection');
  await page.evaluate(() => window.renderHits(window.demoRoot()));
  await page.waitForFunction(() => window.hitsReady);
  const hit = await point(page, 'one', 10, 20);
  await page.mouse.dblclick(hit.x, hit.y);
  expect(await selected(page)).toBe('Front');
  await page.evaluate(() => window.renderHits(window.demoRoot(), true));
  await page.waitForFunction(() => window.appended);
  expect(await selected(page)).toBe('Front');
});

test('selectable text keeps its cursor across frame refreshes', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mouse hover requires a desktop pointer.');
  const p = await point(page);
  await page.mouse.move(p.x, p.y);
  await page.evaluate(() => window.demoRoot().frame());
  expect(await page.locator('#one').evaluate((el) => el.style.cursor)).toBe('text');
});

test('hidden portions of a clipped text box do not claim the pointer', async ({ page }) => {
  await page.evaluate(() => window.renderHits(window.demoRoot()));
  await page.waitForFunction(() => window.hitsReady);
  const occupied = async (y: number) =>
    page.evaluate(
      ({ x, y }) => window.demoRoot().isPointerOverUI({ clientX: x, clientY: y }),
      await point(page, 'one', 8, y),
    );
  expect(await occupied(255)).toBe(true);
  expect(await occupied(275)).toBe(false);
});

for (const replace of [true, false]) {
  test(
    replace ? 'a long press cannot select a replacement string' : 'the end handle stays before a newline',
    async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', 'Trusted touch injection uses Chromium CDP.');
      await page.evaluate(() => window.renderHits(window.demoRoot()));
      await page.waitForFunction(() => window.hitsReady);
      const p = await point(page, 'one', 65, 120);
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 19 }] });
        if (replace) {
          await page.evaluate(() => window.renderHits(window.demoRoot(), true));
          await page.waitForFunction(() => window.appended);
          await page.waitForTimeout(550);
          expect(await selected(page)).toBe('');
        } else {
          const handles = page.locator('[data-ludic-selection-handle]');
          await expect(handles).toHaveCount(2);
          expect(await selected(page)).toBe('next');
          const tops = await handles.evaluateAll((handles) => handles.map((el) => (el as HTMLElement).style.top));
          expect(tops[0]).toBe(tops[1]);
        }
      } finally {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
      }
    },
  );
}

for (const [layer, x, expected] of [
  ['transparent parent', 10, true],
  ['box-none', 75, true],
  ['image', 125, false],
  ['excluded text', 190, false],
  ['unpainted text width', 240, true],
] as const) {
  test('selection occlusion respects ' + layer, async ({ page }) => {
    await page.evaluate(() => window.renderHits(window.demoRoot()));
    await page.waitForFunction(() => window.hitsReady);
    const p = await point(page, 'one', x, 340);
    await expect
      .poll(() => page.evaluate(({ x, y }) => window.demoRoot().isPointerOverUI({ clientX: x, clientY: y }), p))
      .toBe(expected);
  });
}

test('selection only checks occlusion for a geometric hit', async ({ page }) => {
  await page.evaluate(() => window.renderParagraph(window.demoRoot()));
  await page.waitForFunction(() => window.paragraphReady);
  expect(await page.evaluate(() => window.selectionProbes())).toEqual({ miss: 0, hit: 1 });
});

test('a drag scans cells and segments text only for the winning line', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mouse drag');
  await page.evaluate(() => window.renderParagraph(window.demoRoot()));
  await page.waitForFunction(() => window.paragraphReady);
  await page.locator('#one').evaluate((canvas: HTMLCanvasElement) =>
    canvas.addEventListener(
      'pointerdown',
      (event) => {
        window.dragPointer = event.pointerId;
      },
      { once: true },
    ),
  );
  await page.mouse.move(4, 6);
  await page.mouse.down();
  const work = await page.evaluate(() => {
    const node = window.paragraph;
    if (!node) throw new Error('Missing paragraph');
    const { cells, text } = node.shape(node.box.w).selection;
    const iterate = cells[Symbol.iterator];
    let visits = 0,
      segments = 0;
    const segment = Intl.Segmenter.prototype.segment;
    Intl.Segmenter.prototype.segment = function (input) {
      if (input === text) segments++;
      return segment.call(this, input);
    };
    Object.defineProperty(cells, Symbol.iterator, {
      configurable: true,
      value: function* () {
        for (const cell of iterate.call(cells)) {
          visits++;
          yield cell;
        }
      },
    });
    try {
      const canvas = document.querySelector('#one');
      if (!canvas) throw new Error('Missing #one');
      canvas.dispatchEvent(
        new PointerEvent('pointermove', {
          pointerId: window.dragPointer,
          pointerType: 'mouse',
          clientX: 28,
          clientY: 600,
          bubbles: true,
          isPrimary: true,
          buttons: 1,
        }),
      );
      return { visits: visits / cells.length, segments };
    } finally {
      Intl.Segmenter.prototype.segment = segment;
      Reflect.deleteProperty(cells, Symbol.iterator);
    }
  });
  expect(work.visits).toBeGreaterThan(0);
  expect(work.visits).toBeLessThanOrEqual(1);
  expect(work.segments).toBeLessThanOrEqual(1);
  await page.mouse.up();
});

// Install before navigation so the fixture never mixes native and controlled timers.
const touchTest = test.extend({
  page: async ({ page, browserName }, use) => {
    if (browserName === 'chromium') await page.clock.install();
    await use(page);
  },
});

for (const target of ['blank space', 'other text'])
  touchTest(`a tap on ${target} dismisses touch handles but panning preserves them`, async ({ page, browserName }) => {
    touchTest.skip(browserName !== 'chromium', 'Trusted touch injection uses Chromium CDP.');
    // Layout is ready. Don't let controlled clock ticks queue two full WebGL
    // repaints per frame ahead of trusted touch input on software renderers.
    await page.evaluate(() => {
      for (const root of window.selectionDemo.roots) root.stop();
    });
    const paint = () =>
      page.evaluate(() => {
        window.demoRoot().frame();
      });
    const cdp = await page.context().newCDPSession(page);
    const start = await textPoint(page, 'first'),
      other = target === 'blank space' ? await point(page, 'one', 505, 20) : await textPoint(page, 'second');
    const handles = page.locator('[data-ludic-selection-handle]');
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...start, id: 19 }] });
      await expect(handles).toHaveCount(2);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await paint();
      expect(await selected(page)).toBe('Alpha');

      // Keep the initial long press real. Slow CDP acknowledgements must not stretch
      // the subsequent short gestures beyond the 500 ms long-press threshold.
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 5000)));
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...other, id: 20 }] });
      await page.clock.runFor(40);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: other.x, y: other.y + 40, id: 20 }],
      });
      await page.clock.runFor(40);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await paint();
      await expect(handles).toHaveCount(2);
      expect(await selected(page)).toBe('Alpha');
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...other, id: 21 }] });
      await page.clock.runFor(40);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      // A stale long-press timer must not restore selection after release.
      await page.clock.runFor(600);
      await page.clock.resume();
      await paint();
      await expect(handles).toHaveCount(0);
      expect(await selected(page)).toBe('');
    } finally {
      await cdp.detach();
    }
  });

test('shift click extends a word selection by whole words in both directions', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mouse gestures');
  const start = await textPoint(page, 'first', 80);
  await page.mouse.dblclick(start.x, start.y);
  expect(await selected(page)).toBe('bravo');
  await page.keyboard.down('Shift');
  await page.mouse.click(start.x + 35, start.y);
  expect(await selected(page)).toBe('bravo charlie');
  await page.mouse.click(start.x - 65, start.y);
  await page.keyboard.up('Shift');
  expect(await selected(page)).toBe('Alpha bravo');
});

test('native buttons allow explicit label selection and preserve ordinary activation', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mouse gestures');
  await page.goto('/tests/browser/selection/?scroll=native');
  await page.waitForFunction(() => window.selectionDemo?.ready);
  await page.evaluate(() => window.nativeLabels(window.demoRoot()));
  const target = page.locator('[data-ludic-scroll]').getByRole('button', { name: 'Selectable' });
  await target.dblclick({ position: { x: 12, y: 10 } });
  await expect.poll(() => selected(page)).toBe('Target');
  expect(await page.evaluate(() => window.presses ?? 0)).toBe(0);
  await page.getByRole('button', { name: 'Default', exact: true }).click();
  expect(await page.evaluate(() => window.presses)).toBe(1);
});

async function checkMenuTaps(
  page: Page,
  p: { x: number; y: number },
  word: string,
  checkControl?: () => Promise<void>,
) {
  // Layout is ready. Paint at gesture boundaries instead of letting clock
  // ticks queue two full WebGL redraws per frame ahead of trusted input.
  await page.evaluate(() => {
    for (const root of window.selectionDemo.roots) root.stop();
  });
  const paint = () =>
    page.evaluate(() => {
      window.demoRoot().frame();
    });
  const cdp = await page.context().newCDPSession(page);
  const start = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 27 }] });
  const end = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const menu = page.getByRole('menu', { name: 'Text selection' });
  const handles = page.locator('[data-ludic-selection-handle]');
  try {
    await start();
    await expect(menu).toBeVisible();
    await expect(handles).toHaveCount(2);
    await end();
    await paint();
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    expect(await selected(page)).toBe(word);
    await checkControl?.();

    // Keep the first long press real. Slow CDP acknowledgements must not
    // stretch subsequent short taps past the 500 ms long-press threshold.
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 5000)));
    for (const visible of [false, true]) {
      await start();
      await page.clock.runFor(40);
      await end();
      // Allow any stale hold timer or compatibility click to surface.
      await page.clock.runFor(600);
      await paint();
      await expect(menu).toHaveCount(Number(visible));
      await expect(page.locator('[data-ludic-selection-menu]')).toHaveCount(Number(visible));
      await expect(handles).toHaveCount(2);
      expect(await selected(page)).toBe(word);
      await checkControl?.();
    }
    await page.clock.resume();
    await expect(menu).toBeVisible();
  } finally {
    await cdp.detach();
  }
}

for (const mode of ['canvas', 'native'] as const)
  touchTest(mode + ' long press selects a label without activating its control', async ({ page, browserName }) => {
    touchTest.skip(browserName !== 'chromium', 'Trusted touch injection uses Chromium CDP.');
    await page.evaluate((mode) => window.nativeLabels(window.demoRoot(), mode), mode);
    await expect(page.getByRole('button', { name: 'Selectable' })).toBeAttached();
    if (mode === 'native')
      await page.locator('[data-ludic-scroll]').getByRole('button', { name: 'Selectable' }).focus();
    await checkMenuTaps(page, await point(page, 'one', 12, 10), 'Target', async () => {
      expect(await page.evaluate(() => window.presses ?? 0)).toBe(0);
      await expect(page.locator('#one')).toBeFocused();
    });
    await page.keyboard.press('Escape');
    await expect.poll(() => selected(page)).toBe('');
  });

test('dragging either handle inside an atomic selection keeps the full text', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Trusted touch injection uses Chromium CDP.');
  const cdp = await page.context().newCDPSession(page);
  try {
    const p = await textPoint(page, 'all', 44);
    const expected = 'Select this whole reference: LC-2048';
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 5 }] });
    await expect.poll(() => selected(page)).toBe(expected);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    for (const endpoint of ['focus', 'anchor']) {
      const handle = present(
        await page.locator('[data-ludic-selection-handle="' + endpoint + '"]').boundingBox(),
        'bounding box',
      );
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: handle.x + 10, y: handle.y + 10, id: 7 }],
      });
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: p.x + 50, y: p.y + 10, id: 7 }],
      });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      expect(await selected(page)).toBe(expected);
    }
  } finally {
    await cdp.detach();
  }
});

test('the long-press finger continues selecting whole words', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Trusted touch injection uses Chromium CDP.');
  const cdp = await page.context().newCDPSession(page);
  const from = await textPoint(page, 'first', 10),
    to = await textPoint(page, 'first', 83);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...from, id: 9 }] });
    await expect.poll(() => selected(page)).toBe('Alpha');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...to, id: 9 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => selected(page)).toBe('Alpha bravo');
  } finally {
    await cdp.detach();
  }
});

test('Escape passes through a collapsed range but dismisses a word', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mouse gestures');
  const p = await point(page);
  const escape = () =>
    page
      .locator('canvas')
      .first()
      .evaluate((canvas) =>
        canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
      );
  await page.mouse.click(p.x + 15, p.y);
  expect(await escape()).toBe(true);
  await page.mouse.dblclick(p.x, p.y);
  await expect.poll(() => selected(page)).toBe('Alpha');
  expect(await escape()).toBe(false);
  await expect.poll(() => selected(page)).toBe('');
});

async function renderHint(page: Page, ancestor = false) {
  await page.evaluate((ancestor) => {
    window.renderHint(window.demoRoot(), ancestor);
  }, ancestor);
  await page.waitForFunction(() => window.hintReady);
  return () => page.evaluate(() => window.demoRoot().tooltips.getSnapshot()?.text);
}

for (const owner of ['Text', 'Container']) {
  test('a selection press dismisses the ' + owner + ' tooltip until exit', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Mouse selection gesture');
    const hint = await renderHint(page, owner === 'Container');
    const p = await point(page, 'one', 4, 12);
    await page.mouse.move(p.x, p.y);
    await expect.poll(hint).toBe(owner);
    await page.mouse.down();
    expect(await hint()).toBeUndefined();
    await page.mouse.move(p.x + 65, p.y, { steps: 5 });
    await expect.poll(() => selected(page)).not.toBe('');
    expect(await hint()).toBeUndefined();
    await page.mouse.up();
    await page.mouse.move(p.x + 40, p.y);
    expect(await hint()).toBeUndefined();
    await page.mouse.move(p.x + 300, p.y);
    await page.mouse.move(p.x, p.y);
    await expect.poll(hint).toBe(owner);

    // Captured selection movement exits the owner without leaving the canvas.
    await page.mouse.down();
    await page.mouse.move(p.x + 300, p.y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => selected(page)).not.toBe('');
    expect(await hint()).toBeUndefined();
    await page.mouse.move(p.x + 40, p.y);
    await expect.poll(hint).toBe(owner);
    expect(await page.evaluate(() => window.hintGestures)).toEqual([]);
  });
}

test('entering the selection menu clears the underlying tooltip through repaint', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mouse selection gesture');
  const hint = await renderHint(page);
  const p = await point(page, 'one', 20, 12);
  await page.mouse.dblclick(p.x, p.y);
  await expect.poll(() => selected(page)).not.toBe('');
  await page.mouse.move(p.x + 280, p.y);
  await page.mouse.move(p.x + 150, p.y);
  await expect.poll(hint).toBe('Text');
  await page.mouse.click(p.x + 150, p.y, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Select all', exact: true }).hover();
  await page.evaluate(() => {
    window.demoRoot().frame();
  });
  expect(await hint()).toBeUndefined();
  await page.mouse.move(p.x, p.y);
  await expect.poll(hint).toBe('Text');
});

test('selection handles occlude hints even inside the owner', async ({ page, browserName, isMobile }) => {
  test.skip(browserName !== 'chromium' || isMobile, 'Hybrid touch and mouse input uses Chromium CDP.');
  await page.evaluate(() => window.nativeLabels(window.demoRoot()));
  await expect(page.locator('[data-ludic-scroll]').getByRole('button', { name: 'Selectable' })).toBeAttached();
  const hint = () => page.evaluate(() => window.demoRoot().tooltips.getSnapshot()?.text);
  const cdp = await page.context().newCDPSession(page);
  try {
    const p = await point(page, 'one', 12, 10);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 5 }] });
    await expect.poll(() => selected(page)).toBe('Target');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.mouse.move(p.x + 145, p.y);
    await expect.poll(hint).toBe('Labels');
    await page.locator('[data-ludic-selection-handle="focus"]').hover();
    expect(await hint()).toBeUndefined();
  } finally {
    await cdp.detach();
  }
});

test('a tooltip subscriber can destroy the root before selection takes capture', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mouse selection gesture');
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('[ludic-canvas]')) errors.push(message.text());
  });
  const hint = await renderHint(page);
  const p = await point(page, 'one', 20, 12);
  await page.mouse.move(p.x, p.y);
  await expect.poll(hint).toBe('Text');
  await page.evaluate(() => {
    const root = window.demoRoot();
    const canvas = document.querySelector('canvas');
    if (!canvas) throw new Error('Missing canvas');
    canvas.addEventListener(
      'pointerdown',
      (e) => {
        window.hintPointer = e.pointerId;
      },
      { once: true, capture: true },
    );
    root.tooltips.subscribe(() => {
      if (!root.tooltips.getSnapshot()) root.destroy();
    });
  });
  await page.mouse.down();
  try {
    expect(await hint()).toBeUndefined();
    expect(errors).toEqual([]);
    expect(await page.locator('#one').evaluate((el) => el.hasPointerCapture(window.hintPointer))).toBe(false);
    await expect(page.locator('section:has(#one) [data-ludic-text-selection]')).toHaveCount(0);
  } finally {
    await page.mouse.up();
  }
});

test('a collapsed canvas press relinquishes external page text', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Mouse gesture');
  await page.evaluate(() => {
    const label = document.createElement('p');
    label.textContent = 'Outside';
    document.body.append(label);
    const selection = document.getSelection();
    if (!selection) throw new Error('Missing document selection');
    selection.selectAllChildren(label);
  });
  expect(await selected(page)).toBe('Outside');
  const p = await point(page);
  await page.mouse.click(p.x, p.y);
  expect(await selected(page)).toBe('');
});

test('editor focus cancels a pending long press in another root', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Trusted touch injection uses Chromium CDP.');
  const cdp = await page.context().newCDPSession(page);
  const p = await point(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 15 }] });
    const editor = page.getByRole('textbox', { name: 'two editor', exact: true });
    await editor.focus();
    await expect(editor).toBeFocused();
    // Keep the finger down beyond the long-press recognizer deadline.
    await page.waitForTimeout(650);
    await expect(page.locator('[data-ludic-selection-handle]')).toHaveCount(0);
    await expect(editor).toBeFocused();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await cdp.detach();
  }
});

test('a native selection crossing the proxy boundary keeps both endpoints and owns copy', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'Mouse gesture');
  const p = await point(page);
  await page.mouse.dblclick(p.x, p.y);
  await expect.poll(() => selected(page)).toBe('Alpha');
  const result = await page.evaluate(() => {
    const selection = getSelection();
    if (!selection) throw new Error('Missing document selection');
    const anchor = selection.anchorNode;
    if (!anchor) throw new Error('Missing anchorNode');
    const outside = document.createTextNode('Outside');
    document.body.append(outside);
    selection.setBaseAndExtent(anchor, 0, outside, 7);
    const before = selection.toString();
    const event = new ClipboardEvent('copy', { cancelable: true, bubbles: true, clipboardData: new DataTransfer() });
    document.dispatchEvent(event);
    document.dispatchEvent(new Event('selectionchange'));
    return {
      prevented: event.defaultPrevented,
      preserved: selection.toString() === before,
      outside: selection.focusNode === outside,
    };
  });
  expect(result).toEqual({ prevented: false, preserved: true, outside: true });
});

for (const length of [0, 3])
  test(`a native proxy range shortened to ${length} characters retains native copy`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'Mouse gesture');
    const p = await point(page);
    await page.mouse.dblclick(p.x, p.y);
    await expect.poll(() => selected(page)).toBe('Alpha');
    const result = await page.evaluate((length) => {
      const node = document.querySelector('[data-ludic-text-selection]')?.firstChild;
      if (!node) throw new Error('Missing selection proxy text');
      const selection = getSelection();
      if (!selection) throw new Error('Missing document selection');
      selection.setBaseAndExtent(node, 0, node, length);
      const event = new ClipboardEvent('copy', { cancelable: true, bubbles: true, clipboardData: new DataTransfer() });
      document.dispatchEvent(event);
      document.dispatchEvent(new Event('selectionchange'));
      return { prevented: event.defaultPrevented, text: selection.toString() };
    }, length);
    expect(result).toEqual({ prevented: false, text: 'Alpha'.slice(0, length) });
  });

test('copy preserves a combining mark and leaves a later selection in the other root intact', async ({ page }) => {
  for (const [index, text] of ['Cafe\u0301 noir', 'Pin\u0303a'].entries()) {
    await page.evaluate(
      ({ index, text }) => {
        window.paragraphReady = false;
        window.renderParagraph(window.demoRoot(index), text, 24);
      },
      { index, text },
    );
    await page.waitForFunction(() => window.paragraphReady);
  }
  const p = await point(page, 'one', 10, 12);
  await page.mouse.dblclick(p.x, p.y);
  await expect.poll(() => selected(page)).toBe('Cafe\u0301');
  const result = await page.evaluate(async () => {
    const a = window.demoSelection(),
      b = window.demoSelection(1);
    const copies: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copies.push(text);
          // The document has one selection. Transfer it before the copy resolves.
          b.selectAll();
        },
      },
    });
    await a.copy();
    const other = b.text();
    // A stale copy or clear must not claim the second root's selection.
    await a.copy();
    a.clear();
    return { copies, other, retained: b.text(), native: String(getSelection()) };
  });
  expect(result).toEqual({ copies: ['Cafe\u0301'], other: 'Pin\u0303a', retained: 'Pin\u0303a', native: 'Pin\u0303a' });
});

test('root selection controls respect ownership, fallback copy and teardown', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const one = window.demoRoot(),
      a = window.demoSelection(),
      b = window.demoSelection(1);
    const copies: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error('denied');
        },
      },
    });
    document.execCommand = (command) => {
      if (command === 'copy') copies.push(String(getSelection()));
      return true;
    };
    a.selectAll();
    const text = a.text();
    await a.copy();
    b.selectAll();
    await a.copy();
    a.clear();
    const other = b.text();
    const native = String(getSelection());
    b.clear();
    one.destroy();
    a.selectAll();
    return { copies, text, other, native, empty: [a.text(), b.text(), String(getSelection())] };
  });
  expect(result.text).toContain('Selectable canvas text');
  expect(result.copies).toEqual([result.text]);
  expect(result.other).toContain('Selectable canvas text');
  expect(result.native).toBe(result.other);
  expect(result.empty).toEqual(['', '', '']);
});

test('selection settings stay local to each canvas', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Trusted touch injection requires CDP');
  await page.goto('/tests/browser/selection/?customSelection');
  await page.waitForFunction(() => window.selectionDemo?.ready);
  const point = await textPoint(page, 'first');
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    const handle = page.locator('[data-ludic-selection-handle]').first();
    await expect(handle).toHaveCSS('background-color', 'rgb(0, 238, 68)');
    await expect(handle).toHaveCSS('border-top-left-radius', '0px');
    const selected = await page.evaluate(() => {
      const enabled = window.demoSelection(),
        disabled = window.demoSelection(1);
      disabled.selectAll();
      return [enabled.text(), disabled.text()];
    });
    expect(selected[0]).not.toBe('');
    expect(selected[1]).toBe('');
  } finally {
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
  }
});

test('native scroll tiles use the root selection highlight and clear it again', async ({ page }) => {
  await page.goto('/tests/browser/selection/?scroll=native&customSelection');
  await page.waitForFunction(() => window.selectionDemo?.ready);
  const tile = page.locator('section:has(#one) [data-ludic-scroll-tile="0"]');
  await expect(tile).toBeAttached();
  const hasHighlight = () =>
    tile.evaluate((el: HTMLCanvasElement) => {
      // A replaced tile releases its backing store between locator resolution
      // and evaluation. Neither highlight assertion can use that stale tile.
      if (!el.isConnected || !el.width || !el.height) return undefined;
      const context = el.getContext('2d');
      if (!context) throw new Error('Missing 2d context');
      const pixels = context.getImageData(0, 0, el.width, el.height).data;
      for (let i = 0; i < pixels.length; i += 4) {
        if ((pixels[i] ?? NaN) > 245 && (pixels[i + 1] ?? NaN) < 5 && Math.abs((pixels[i + 2] ?? NaN) - 34) < 5)
          return true;
      }
      return false;
    });
  await expect.poll(hasHighlight).toBe(false);
  await page.evaluate(() => window.demoSelection().selectAll());
  await expect.poll(hasHighlight).toBe(true);
  await page.evaluate(() => window.demoSelection().clear());
  await expect.poll(hasHighlight).toBe(false);
});

touchTest(
  'tapping a selected word toggles the touch menu without clearing the range',
  async ({ page, browserName }) => {
    touchTest.skip(browserName !== 'chromium', 'Trusted touch injection uses Chromium CDP.');
    await checkMenuTaps(page, await textPoint(page, 'first'), 'Alpha');
  },
);

test('native handles travel with the selected tile before the next application frame', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Trusted touch injection uses Chromium CDP.');
  await page.goto('/tests/browser/selection/?scroll=native');
  await page.waitForFunction(
    () => window.selectionDemo?.ready && window.demoScroll('one').getSnapshot().mode === 'native',
  );
  const geometry = await page.evaluate(() => window.demoBox('one:scroll'));
  const p = await point(page, 'one', geometry.x + 25, geometry.y + 20);
  const cdp = await page.context().newCDPSession(page);
  const handles = page.locator('section:has(#one) [data-ludic-scroll] [data-ludic-selection-handle]');
  const menu = page.getByRole('menu', { name: 'Text selection' });
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 31 }] });
    await expect(menu).toBeVisible();
    await expect(handles).toHaveCount(2);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(await selected(page)).toBe('Log');
    await expect(page.locator('#one')).toBeFocused();
    const shift = await handles.evaluateAll((controls) => {
      const viewport = controls[0]?.closest('[data-ludic-scroll]');
      if (!viewport) throw new Error('Missing scroll viewport');
      const before = controls.map((c) => c.getBoundingClientRect().top);
      viewport.scrollTop = 12;
      return {
        offset: viewport.scrollTop,
        drift: controls.map((c, i) => (before[i] ?? NaN) - c.getBoundingClientRect().top - viewport.scrollTop),
      };
    });
    expect(shift.offset).toBeGreaterThan(10);
    for (const drift of shift.drift) expect(Math.abs(drift)).toBeLessThan(0.1);
    const scroll = (offset: number) => page.evaluate((offset) => window.demoScroll('one').scrollTo(offset), offset);
    await scroll(72);
    await expect(handles.first()).toBeHidden();
    await expect(menu).toBeHidden();
    await scroll(12);
    await expect(handles.first()).toBeVisible();
    await expect(menu).toBeVisible();
    expect(present(await menu.boundingBox(), 'bounding box').y).toBeGreaterThan(p.y - 100);
    await page.evaluate(() => window.demoSelection().clear());
    await expect(handles).toHaveCount(0);
  } finally {
    await cdp.detach();
  }
});

test('native selection keeps edge grips usable without extending the viewport or owning the menu', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Trusted touch injection uses Chromium CDP.');
  await page.evaluate(() => window.nativeEdges(window.demoRoot()));
  const viewport = page.locator('section:has(#one) [data-ludic-scroll]');
  const handles = viewport.locator('[data-ludic-selection-handle]');
  const menu = page.getByRole('menu', { name: 'Text selection' });
  await expect(viewport).toBeVisible();
  const box = present(await viewport.boundingBox(), 'bounding box');
  const extent = () => viewport.evaluate((v) => v.scrollHeight);
  const height = await extent();
  const cdp = await page.context().newCDPSession(page);
  const press = (x: number, y: number) =>
    cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 9 }] });
  const release = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  try {
    for (const bottom of [false, true]) {
      if (bottom) {
        await page.evaluate(() => {
          window.demoSelection().clear();
          window.edgeScroll.scrollTo(200);
        });
        await expect.poll(() => page.evaluate(() => window.edgeScroll.getSnapshot().offset)).toBe(200);
      }
      await press(box.x + (bottom ? 216 : 2), box.y + (bottom ? 89 : 11));
      await expect(menu).toBeVisible();
      await release();
      await expect(handles).toHaveCount(2);
      expect(await selected(page)).toBe(bottom ? 'Evening' : 'I');
      expect(await extent()).toBe(height);
      await expect(viewport.getByRole('menu')).toHaveCount(0);
      for (const handle of await handles.all()) {
        const rect = present(await handle.boundingBox(), 'bounding box');
        expect(rect.x).toBeGreaterThanOrEqual(box.x - 0.1);
        expect(rect.x + rect.width).toBeLessThanOrEqual(box.x + 240.1);
        expect(rect.y).toBeGreaterThanOrEqual(box.y - 0.1);
        expect(rect.y + rect.height).toBeLessThanOrEqual(box.y + 100.1);
        expect(
          await handle.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
          }),
        ).toBe(true);
      }
    }
    const end = present(await handles.last().boundingBox(), 'bounding box');
    await press(end.x + end.width / 2, end.y + end.height / 2);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: end.x - 20, y: end.y + end.height / 2, id: 9 }],
    });
    await release();
    await expect.poll(() => selected(page)).toMatch(/^Eve(n(in?)?)?$/);
    await expect(menu).toBeVisible();
    await expect(viewport.getByRole('menu')).toHaveCount(0);
    expect(await extent()).toBe(height);
  } finally {
    await cdp.detach();
  }
});

test('a touch handle grows by words and shrinks by characters', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Trusted touch injection uses Chromium CDP.');
  const cdp = await page.context().newCDPSession(page);
  const p = await textPoint(page, 'first');
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 9 }] });
    await expect.poll(() => selected(page)).toBe('Alpha');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const handle = present(await page.locator('[data-ludic-selection-handle="focus"]').boundingBox(), 'bounding box');
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: handle.x + 10, y: handle.y + 10, id: 7 }],
    });
    const move = (x: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: p.x + x, y: p.y + 10, id: 7 }],
      });
    await move(65);
    await expect.poll(() => selected(page)).toBe('Alpha bravo');
    await move(54);
    await expect.poll(() => selected(page)).toMatch(/^Alpha b(?:r(?:av?)?)?$/);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await cdp.detach();
  }
});

test('scrolling the selected word out of view hides its menu until the handles settle back', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Trusted touch injection uses Chromium CDP.');
  const geometry = await page.evaluate(() => window.demoBox('one:scroll'));
  const p = await point(page, 'one', geometry.x + 25, geometry.y + 20);
  const cdp = await page.context().newCDPSession(page);
  const menu = page.getByRole('menu', { name: 'Text selection' });
  const scroll = (offset: number) => page.evaluate((offset) => window.demoScroll('one').scrollTo(offset), offset);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p, id: 31 }] });
    await expect(menu).toBeVisible();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await scroll(72);
    await expect(page.locator('[data-ludic-selection-handle]').first()).toBeHidden();
    await expect(menu).toBeHidden();
    expect(await selected(page)).toBe('Log');
    await scroll(0);
    await expect(menu).toBeVisible();
  } finally {
    await cdp.detach();
  }
});

test('callout suppression is scoped to a mounted selection surface', async ({ page }) => {
  const canvas = page.locator('#one');
  await expect(canvas).toHaveCSS('user-select', 'none');
  await page.evaluate(() => window.demoRoot().destroy());
  expect(await canvas.evaluate((el) => el.style.userSelect)).toBe('');
  await expect(page.locator('#two')).toHaveCSS('user-select', 'none');
});

for (const state of ['visible', 'hidden', 'box-none', 'blurred', 'background']) {
  test(`mouse drag through text over a ${state} scroll track`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'Mouse gestures');
    await page.evaluate((state) => {
      window.renderTrack(window.demoRoot(), state === 'box-none');
    }, state);
    // Freeze the application clock while the component mounts.
    await page.waitForFunction(() => {
      window.demoRoot().frame(1000);
      return window.trackScroll.getSnapshot().connected;
    });
    if (state === 'hidden') await page.evaluate(() => window.demoRoot().frame(3000));
    const start = await point(page, 'one', 193, 12);
    await page.mouse.move(start.x, start.y);
    if (state === 'blurred' || state === 'background') {
      if (state === 'background') await page.mouse.click(start.x, start.y);
      await page.evaluate((state) => {
        if (state === 'blurred') window.dispatchEvent(new Event('blur'));
        else {
          Object.defineProperty(document, 'hidden', { value: true, configurable: true });
          document.dispatchEvent(new Event('visibilitychange'));
          Reflect.deleteProperty(document, 'hidden');
        }
        const root = window.demoRoot();
        root.frame(1050);
        root.frame(3000);
      }, state);
    }
    await page.mouse.down();
    await page.mouse.move(start.x - 80, start.y + 50, { steps: 5 });
    await page.mouse.up();
    const offset = await page.evaluate(() => {
      window.demoRoot().frame(3100);
      return window.trackScroll.getSnapshot().offset;
    });
    if (state === 'visible') {
      expect(offset).toBeCloseTo(200);
      expect(await selected(page)).toBe('');
    } else {
      expect(offset).toBe(0);
      expect(await selected(page)).not.toBe('');
    }
  });
}

for (const [agent, points, color, width, corner] of [
  ['Macintosh', 5, 'rgb(0, 122, 255)', '4px', '50%'],
  ['Android', 5, 'rgb(26, 115, 232)', '2px', '0px'],
] as const) {
  test(`touch selection defaults follow ${agent} with multiple contacts`, async ({ page, browserName, isMobile }) => {
    test.skip(browserName !== 'chromium' || !isMobile, 'Trusted touch injection uses mobile Chromium.');
    await page.addInitScript(
      ({ agent, points }) => {
        Object.defineProperties(navigator, { userAgent: { value: agent }, maxTouchPoints: { value: points } });
      },
      { agent, points },
    );
    await page.reload();
    await page.waitForFunction(() => window.selectionDemo?.ready);
    const p = await textPoint(page, 'first');
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
      const handle = page.locator('[data-ludic-selection-handle]').first();
      await expect(handle).toHaveCSS('background-color', color);
      await expect(handle).toHaveCSS('border-top-width', width);
      await expect(handle).toHaveCSS('border-top-left-radius', corner);
    } finally {
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await session.detach();
    }
  });
}
