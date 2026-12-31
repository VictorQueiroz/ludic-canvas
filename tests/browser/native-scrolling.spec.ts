import { expect, test } from '@playwright/test';
import { panTouch } from './touch-pan.ts';
import { renderedColors } from './rendered-pixels.ts';
import { present } from '../../src/present.ts';

declare global {
  interface Window {
    nativeFocused: Element | null;
    /** The second root created by the isolation test. */
    nativeSecond: Awaited<ReturnType<Window['nativeScrolling']['second']>>;
  }
}

test('native scroll pixels and pointer targets stay above a positioned canvas layer', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/');
  const canvas = page.locator('body > canvas');
  await expect(page.getByRole('button', { name: 'Row 0', exact: true })).toBeAttached();
  for (const zIndex of ['1', '9', 'auto']) {
    await canvas.evaluate((element, zIndex) => {
      element.style.position = 'relative';
      element.style.zIndex = zIndex;
      element.style.background = '#800000';
    }, zIndex);
    await expect
      .poll(async () => {
        await page.evaluate(() => window.nativeScrolling.frame());
        const box = present(await canvas.boundingBox(), 'bounding box');
        return (await renderedColors(page, { x: box.x + 180, y: box.y + 10, width: 30, height: 20 }, [[32, 48, 64]]))
          .counts[0];
      })
      .toBe(600);
    const hit = await canvas.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return Boolean(document.elementFromPoint(box.x + 200, box.y + 20)?.closest('[data-ludic-scroll]'));
    });
    expect(hit, `native input surface is above canvas z-index ${zIndex}`).toBe(true);
  }
  expect(await page.evaluate(() => window.nativeScrolling.errors)).toEqual([]);
});

test('a native region that turns horizontal keeps the offset queued for its new axis', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/');
  await expect(page.getByRole('button', { name: 'Row 0', exact: true })).toBeAttached();
  const mode = () => page.evaluate(() => window.nativeScrolling.scroll.getSnapshot().mode);
  // Taller than wide, so the two axes end at different offsets.
  await page.locator('body > canvas').evaluate((canvas) => {
    canvas.style.width = '100px';
    canvas.style.height = '300px';
  });
  await expect.poll(mode).toBe('native');
  await expect
    .poll(() => page.evaluate(() => window.nativeScrolling.scroll.getSnapshot().viewportHeight))
    .toBeGreaterThan(200);
  // React commits the turn in a later task. A frame before that would spend the offset on the old axis.
  const committed = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.pause();
    const before = c.committed;
    c.change('turned');
    c.scroll.scrollTo(1e6);
    return before;
  });
  await expect.poll(() => page.evaluate(() => window.nativeScrolling.committed)).toBeGreaterThan(committed);
  await page.evaluate(() => window.nativeScrolling.frame());
  await expect.poll(mode).toBe('canvas');
  const { axis, offset, maxOffset, viewportWidth, viewportHeight } = await page.evaluate(() => {
    window.nativeScrolling.frame();
    return window.nativeScrolling.scroll.getSnapshot();
  });
  expect(axis).toBe('horizontal');
  expect(viewportWidth).toBeLessThan(viewportHeight);
  expect(offset).toBe(maxOffset);
  expect(await page.evaluate(() => window.nativeScrolling.errors)).toEqual([]);
});

test('a fading blocker releases native scrolling while its outgoing pixels remain on the tile', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=leaving-block');
  await expect(page.getByRole('button', { name: 'Row 0', exact: true })).toBeAttached();
  const commit = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.pause();
    c.change('simple');
    return c.committed;
  });
  await expect.poll(() => page.evaluate(() => window.nativeScrolling.committed)).toBeGreaterThan(commit);
  const samples = await page.evaluate(() => {
    const c = window.nativeScrolling;
    const now = performance.now();
    return [0, 150, 200, 600].map((delta) => {
      if (delta === 150) c.scroll.scrollTo(30);
      const info = c.root.frame(now + delta);
      // Refreshed tiles are appended after untouched neighbors, not in row order.
      const tile = [...document.querySelectorAll<HTMLCanvasElement>('[data-ludic-scroll-tile]')].find(
        (t) => t.style.top === '0px',
      );
      if (!tile) return null;
      const dpr = tile.width / 320;
      const context = tile.getContext('2d');
      if (!context) throw new Error('Missing 2d context');
      const pixel = (y: number) => [...context.getImageData(200 * dpr, y * dpr, 1, 1).data];
      return {
        color: pixel(20),
        next: pixel(50),
        copies: info.nativeScroll?.copiedTiles,
        offset: c.scroll.getSnapshot().offset,
      };
    });
  });
  expect(samples[0]?.color).toEqual([128, 64, 32, 255]);
  expect(samples[1]?.offset).toBeCloseTo(30, 0);
  expect(samples[1]?.color[0]).toBeGreaterThan(32);
  expect(samples[1]?.next).toEqual([24, 40, 56, 255]);
  expect(samples[2]?.copies).toBe(1);
  expect(samples[3]?.color).toEqual([32, 48, 64, 255]);
});

test('native tiles repaint the final animation state after a delayed frame', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=transition-red');
  await expect(page.getByRole('button', { name: 'Row 0', exact: true })).toBeAttached();
  const start = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.pause();
    const now = performance.now();
    c.root.frame(now);
    const committed = c.committed;
    c.change('transition-green');
    return { now, committed };
  });
  await expect.poll(() => page.evaluate(() => window.nativeScrolling.committed)).toBeGreaterThan(start.committed);
  const result = await page.evaluate((now) => {
    const c = window.nativeScrolling;
    const sample = () => {
      const tile = document.querySelector<HTMLCanvasElement>('[data-ludic-scroll-tile]');
      if (!tile) throw new Error('Missing [data-ludic-scroll-tile]');
      const dpr = tile.width / 320;
      const context = tile.getContext('2d');
      if (!context) throw new Error('Missing 2d context');
      return [...context.getImageData(200 * dpr, 20 * dpr, 1, 1).data];
    };
    c.root.frame(now + 1);
    const initial = sample();
    const settled = c.root.frame(now + 201);
    const final = sample();
    const idle = c.root.frame(now + 401);
    return {
      initial,
      final,
      settled: settled.nativeScroll?.copiedTiles,
      idle: idle.nativeScroll?.copiedTiles,
      errors: c.errors,
    };
  }, start.now);
  expect(result.initial).toEqual([255, 0, 0, 255]);
  expect(result.final).toEqual([0, 255, 0, 255]);
  expect(result.settled).toBeGreaterThan(0);
  expect(result.idle).toBe(0);
  expect(result.errors).toEqual([]);
});

test('blocking descendants prevent activation of covered controls', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=block');
  await expect(page.getByRole('button', { name: 'Row 0', exact: true })).toBeAttached();
  const box = present(await page.locator('body > canvas').boundingBox(), 'bounding box');
  await page.mouse.click(box.x + 200, box.y + 20);
  await page.evaluate(() => window.nativeScrolling.frame());
  await expect(page.getByRole('button', { name: 'Row 0 selected', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.nativeScrolling.scroll.getSnapshot().mode)).toBe('canvas');
  expect(await page.evaluate(() => window.nativeScrolling.errors)).toEqual([]);
});

test('height-only viewport changes repaint percentage-sized native tile content', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=viewport-resize&reduced');
  await expect(page.getByRole('button', { name: 'Percent target', exact: true })).toBeAttached();
  const result = await page.evaluate(() => {
    const c = window.nativeScrolling;
    const canvas = document.querySelector<HTMLCanvasElement>('body > canvas');
    if (!canvas) throw new Error('Missing body > canvas');
    const sample = () => {
      c.frame();
      const tile = document.querySelector<HTMLCanvasElement>('[data-ludic-scroll-tile]');
      if (!tile) throw new Error('Missing [data-ludic-scroll-tile]');
      const dpr = tile.width / 320;
      const context = tile.getContext('2d');
      if (!context) throw new Error('Missing 2d context');
      return [...context.getImageData(200 * dpr, 165 * dpr, 1, 1).data];
    };
    const target = document.querySelector<HTMLButtonElement>('button[aria-label="Percent target"]');
    if (!target) throw new Error('Missing button[aria-label="Percent target"]');
    const before = sample();
    const beforeHeight = target.getBoundingClientRect().height;
    canvas.style.height = '700px';
    const after = sample();
    return {
      before,
      after,
      beforeHeight,
      afterHeight: target.getBoundingClientRect().height,
      snapshot: c.scroll.getSnapshot(),
      errors: c.errors,
    };
  });
  expect(result.snapshot.mode).toBe('native');
  expect(result.beforeHeight).toBe(150);
  expect(result.afterHeight).toBe(175);
  expect(result.before).not.toEqual([255, 0, 0, 255]);
  expect(result.after).toEqual([255, 0, 0, 255]);
  expect(result.errors).toEqual([]);
});

test('hover-only targets retain callbacks through fallback while native buttons keep hover support', async ({
  page,
}) => {
  for (const kind of ['hover-only', 'hover-button']) {
    await page.goto(`/tests/browser/native-scrolling/?kind=${kind}`);
    await expect(page.getByRole('button', { name: 'Row 0', exact: true })).toBeAttached();
    const box = present(await page.locator('body > canvas').boundingBox(), 'bounding box');
    await page.mouse.move(box.x + 200, box.y + 20);
    await expect.poll(() => page.evaluate(() => window.nativeScrolling.hoverEvents)).toContain(true);
    expect(await page.evaluate(() => window.nativeScrolling.scroll.getSnapshot().mode)).toBe(
      kind === 'hover-only' ? 'canvas' : 'native',
    );
    await page.mouse.move(box.x + box.width + 10, box.y + 20);
    await expect.poll(() => page.evaluate(() => window.nativeScrolling.hoverEvents)).toContain(false);
    expect(await page.evaluate(() => window.nativeScrolling.errors)).toEqual([]);
  }
});

test('a touch press on a mirrored scroll button clears cached tooltip coordinates', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=hover-button');
  const row = page.getByRole('button', { name: 'Row 0', exact: true });
  const hint = () => page.evaluate(() => window.nativeScrolling.root.tooltips.getSnapshot()?.text);
  await row.hover();
  await expect.poll(hint).toBe('Open');
  const box = present(await row.boundingBox(), 'bounding box');
  const touch = {
    pointerType: 'touch',
    pointerId: 8,
    isPrimary: true,
    button: 0,
    buttons: 1,
    clientX: box.x + 10,
    clientY: box.y + 10,
  };
  await row.dispatchEvent('pointerdown', touch);
  expect(await hint()).toBeUndefined();
  await row.dispatchEvent('pointercancel', { ...touch, buttons: 0 });
  await page.evaluate(() => {
    window.nativeScrolling.frame();
  });
  expect(await hint()).toBeUndefined();
});

test('native controls retain Yoga geometry under document-wide button styles', async ({ page }) => {
  for (const query of ['', '?kind=canvas']) {
    await page.goto(`/tests/browser/native-scrolling/${query}`);
    const row = page.getByRole('button', { name: 'Row 0', exact: true });
    await expect(row).toBeAttached();
    await page.addStyleTag({
      content:
        'button { min-width:200px; min-height:80px; max-width:240px; max-height:96px; transform:translate(20px,10px); }',
    });
    const boxes = await row.evaluate((element) => {
      const canvas = document.querySelector('canvas')?.getBoundingClientRect();
      if (!canvas) throw new Error('Missing canvas');
      const rect = element.getBoundingClientRect();
      return { x: rect.x - canvas.x, y: rect.y - canvas.y, width: rect.width, height: rect.height };
    });
    expect(boxes).toEqual({ x: 0, y: 0, width: 320, height: 40 });
    if (!query) {
      await row.click({ position: { x: 300, y: 20 } });
      await expect(page.getByRole('button', { name: 'Row 0 selected', exact: true })).toBeAttached();
    }
  }
});

test('eligible scrolling uses actual native canvas tiles from the mounted tree', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/');
  await expect(page.getByLabel('Row 0', { exact: true })).toBeAttached();
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
  const state = await page.evaluate(() => {
    const c = window.nativeScrolling;
    const frame = c.frame();
    const tile = document.querySelector<HTMLCanvasElement>('[data-ludic-scroll-tile]');
    if (!tile) throw new Error('Missing [data-ludic-scroll-tile]');
    const context = tile.getContext('2d');
    if (!context) throw new Error('Missing 2d context');
    return {
      snapshot: c.scroll.getSnapshot(),
      info: frame.nativeScroll,
      pixel: [...context.getImageData(12, 12, 1, 1).data],
      errors: c.errors,
    };
  });
  expect(state.snapshot.mode).toBe('native');
  expect(state.pixel[3]).toBeGreaterThan(0);
  const info = present(state.info, 'native scroll info');
  expect(info.regions).toBe(1);
  expect(info.rasterBytes).toBeLessThanOrEqual(16 * 1024 * 1024);
  expect(state.errors).toEqual([]);
});

test('scroll commands, real item state, focus reveal and teardown retain their contracts', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/');
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
  await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.scroll.scrollTo(6000);
    c.frame();
  });
  await page.getByRole('button', { name: 'Row 151', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Row 151 selected', exact: true })).toBeAttached();
  await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.root.focus('row-0');
    c.frame();
  });
  await expect.poll(() => page.evaluate(() => window.nativeScrolling.scroll.getSnapshot().offset)).toBe(0);
  await page.evaluate(() => window.nativeScrolling.destroy());
  await expect(page.locator('[data-ludic-scroll], [data-ludic-canvas]')).toHaveCount(0);
});

test('native VirtualList fills a bounded raster window and paints a distant jump in one frame', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=virtual');
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
  const result = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.virtual.scrollToIndex(30000, 'start');
    const frame = c.frame();
    return { frame, state: c.virtual.scroll.getSnapshot(), tree: JSON.stringify(c.root.inspect()), errors: c.errors };
  });
  expect(result.state.mode).toBe('native');
  expect(result.tree).toContain('Virtual 30000');
  expect(present(result.frame.profile, 'frame profile').mountedNodes).toBeLessThan(150);
  expect(present(result.frame.nativeScroll, 'native scroll info').tiles).toBeGreaterThan(0);
  expect(result.errors).toEqual([]);
});

test('invalid backdrop radii do not disable native scrolling', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=invalid-blur');
  await expect(page.getByLabel('Row 0', { exact: true })).toBeAttached();
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
});

test('unsupported arrangements preserve canvas scrolling and native surfaces survive mode changes', async ({
  page,
}) => {
  for (const kind of [
    'canvas',
    'editor',
    'nested',
    'overlap',
    'overlay-flare',
    'blur',
    'overlay-blur',
    'pointer-light',
    'gesture',
    'scale',
    'unlabeled',
  ]) {
    await page.goto(`/tests/browser/native-scrolling/?kind=${kind}`);
    await expect(page.getByLabel('Row 0', { exact: true })).toBeAttached();
    await expect(page.locator('[data-ludic-scroll]')).toHaveCount(0);
    expect(await page.evaluate(() => window.nativeScrolling.scroll.getSnapshot().mode)).toBe('canvas');
  }
  await page.goto('/tests/browser/native-scrolling/?shared');
  await expect(page.getByLabel('Row 0', { exact: true })).toBeAttached();
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(0);
});

test('presentation changes retain the offset, focused DOM control and React state', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/');
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
  await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.scroll.scrollTo(6000);
    c.frame();
  });
  await page.getByRole('button', { name: 'Row 151', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Row 151 selected', exact: true })).toBeAttached();
  await page.evaluate(() => {
    window.nativeFocused = document.activeElement;
    window.nativeScrolling.change('canvas');
  });
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.nativeScrolling.scroll.getSnapshot().mode)).toBe('canvas');
  await page.evaluate(() => window.nativeScrolling.change('simple'));
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
  const state = await page.evaluate(() => ({
    snapshot: window.nativeScrolling.scroll.getSnapshot(),
    sameFocus: document.activeElement === window.nativeFocused,
    label: document.activeElement?.getAttribute('aria-label'),
  }));
  expect(state.snapshot.offset).toBe(6000);
  expect(state.sameFocus).toBe(true);
  expect(state.label).toBe('Row 151 selected');
});

test('native surfaces and handles remain isolated across roots', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/');
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
  await page.evaluate(async () => {
    const c = window.nativeScrolling;
    const second = (window.nativeSecond = await c.second());
    c.scroll.scrollTo(400);
    c.frame();
    second.scroll.scrollTo(800);
    second.root.frame();
  });
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(2);
  const state = await page.evaluate(() => {
    const c = window.nativeScrolling;
    const before = { first: c.scroll.getSnapshot().offset, second: window.nativeSecond.scroll.getSnapshot().offset };
    c.destroy();
    const after = window.nativeSecond.root.frame().nativeScroll;
    window.nativeSecond.root.destroy();
    return { before, after };
  });
  expect(state.before).toEqual({ first: 400, second: 800 });
  expect(state.after?.regions).toBe(1);
  await expect(page.locator('[data-ludic-scroll], [data-ludic-canvas]')).toHaveCount(0);
});

test('small budgets fall back and explicit unsupported native mode reports an error', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?budget=100');
  await expect(page.getByLabel('Row 0', { exact: true })).toBeAttached();
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(0);
  expect(await page.evaluate(() => window.nativeScrolling.scroll.getSnapshot().mode)).toBe('canvas');
  await page.goto('/tests/browser/native-scrolling/?kind=required&shared');
  await expect
    .poll(() => page.evaluate(() => window.nativeScrolling?.errors.join(' ') ?? ''))
    .toContain('root-owned WebGL context');
});

test('native touch panning cancels activation and a subsequent tap uses native clicks', async ({
  page,
  browserName,
  isMobile,
}) => {
  test.skip(
    browserName !== 'chromium' || !isMobile,
    'Trusted touch-drag injection is mobile Chromium-only; other projects cover native structure and commands.',
  );
  await page.goto('/tests/browser/native-scrolling/');
  const viewport = page.locator('[data-ludic-scroll]');
  await expect(viewport).toHaveCount(1);
  await panTouch(page, viewport, 180);
  await expect.poll(() => page.evaluate(() => window.nativeScrolling.scroll.getSnapshot().offset)).toBeGreaterThan(50);
  await expect(page.getByRole('button', { name: /selected/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Row 6', exact: true }).tap();
  await expect(page.getByRole('button', { name: 'Row 6 selected', exact: true })).toBeAttached();
});

test('native anchors use the new extent before a text-scale row-height command', async ({ page }) => {
  await page.goto('/tests/browser/virtual/?native');
  await expect(page.getByLabel('Row 0', { exact: true })).toBeAttached();
  await page.evaluate(() => {
    const c = window.virtual;
    c.handle.scroll.scrollTo(4005);
    c.frame();
    c.reverse();
  });
  await expect
    .poll(() => page.evaluate(() => Math.abs(window.virtual.handle.scroll.getSnapshot().offset - 1595965)))
    .toBeLessThan(1);
  await page.evaluate(() => {
    const c = window.virtual;
    c.root.setTextScale(1.5);
    c.rowHeight(60);
  });
  await expect
    .poll(() => page.evaluate(() => Math.abs(window.virtual.handle.scroll.getSnapshot().offset - 2393945)))
    .toBeLessThan(1);
  expect(await page.evaluate(() => window.virtual.handle.scroll.getSnapshot().mode)).toBe('native');
  expect(await page.evaluate(() => window.virtual.frame().profile?.mountedNodes)).toBeLessThan(150);
});

test('content beyond native browser height limits retains the canvas command range', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=virtual&height=1000');
  await expect(page.getByRole('option', { name: 'Virtual 0', exact: true })).toBeAttached();
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(0);
  const state = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.virtual.scrollToIndex(39999, 'end');
    c.frame();
    return c.virtual.scroll.getSnapshot();
  });
  expect(state.mode).toBe('canvas');
  expect(state.offset).toBe(39999760);
});

test('a window blur clears a native press without activating the item', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?reduced');
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Row 0', exact: true }).dispatchEvent('pointerdown', {
    pointerId: 12,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    buttons: 1,
    clientX: 12,
    clientY: 12,
  });
  const colors = await page.evaluate(() => {
    const c = window.nativeScrolling;
    const now = performance.now();
    c.root.frame(now + 100);
    const sample = () => {
      const tile = document.querySelector<HTMLCanvasElement>('[data-ludic-scroll-tile="0"]');
      const context = tile?.getContext('2d');
      if (!context) throw new Error('Missing painted tile');
      return [...context.getImageData(200, 30, 1, 1).data];
    };
    const pressed = sample();
    window.dispatchEvent(new Event('blur'));
    c.root.frame(now + 200);
    return { pressed, released: sample(), errors: c.errors };
  });
  expect(colors.pressed[3]).toBeLessThan(present(colors.released[3], 'released entry'));
  expect(colors.errors).toEqual([]);
  await expect(page.getByRole('button', { name: /selected/ })).toHaveCount(0);
});

test('text scaling refreshes native pixels without changing fixed row geometry', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?reduced');
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
  const result = await page.evaluate(() => {
    const c = window.nativeScrolling;
    const pixels = () => {
      const tile = document.querySelector<HTMLCanvasElement>('[data-ludic-scroll-tile="0"]');
      const context = tile?.getContext('2d');
      if (!context) throw new Error('Missing painted tile');
      return [...context.getImageData(0, 0, 150, 40).data];
    };
    const before = pixels();
    const extent = c.scroll.getSnapshot().contentHeight;
    c.root.setTextScale(1.5);
    const frame = c.frame();
    const after = pixels();
    return {
      changed: before.some((value, i) => value !== after[i]),
      copied: frame.nativeScroll?.copiedTiles,
      extent,
      nextExtent: c.scroll.getSnapshot().contentHeight,
    };
  });
  expect(result.changed).toBe(true);
  expect(result.copied).toBeGreaterThan(0);
  expect(result.nextExtent).toBe(result.extent);
});

test('prepared native pixels move while application frames are paused', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/');
  await expect(page.locator('[data-ludic-scroll-tile="0"]')).toBeAttached();
  const result = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.pause();
    const viewport = document.querySelector<HTMLElement>('[data-ludic-scroll]');
    if (!viewport) throw new Error('Missing [data-ludic-scroll]');
    const tile = document.querySelector<HTMLElement>('[data-ludic-scroll-tile="0"]');
    if (!tile) throw new Error('Missing [data-ludic-scroll-tile="0"]');
    const before = tile.getBoundingClientRect().top;
    viewport.scrollTop = 80;
    return { moved: before - tile.getBoundingClientRect().top, offset: c.scroll.getSnapshot().offset };
  });
  expect(result.moved).toBe(80);
  expect(result.offset).toBe(0);
});

test('context loss suspends native surfaces and recovery preserves state and scrolling', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/');
  const viewport = page.locator('[data-ludic-scroll]');
  await expect(viewport).toBeVisible();
  await page.getByRole('button', { name: 'Row 0', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Row 0 selected', exact: true })).toBeAttached();
  await page.evaluate(() => window.nativeScrolling.contextLoss.loseContext());
  await expect(viewport).toBeHidden();
  await expect(page.getByRole('button', { name: 'Row 0 selected', exact: true, includeHidden: true })).toBeHidden();
  await page.evaluate(() => window.nativeScrolling.contextLoss.restoreContext());
  await expect(viewport).toBeVisible();
  await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.scroll.scrollTo(400);
    c.frame();
  });
  await page.getByRole('button', { name: 'Row 11', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Row 11 selected', exact: true })).toBeAttached();
  expect(await page.evaluate(() => window.nativeScrolling.errors)).toEqual([]);
});

for (const [kind, source, overwrite] of [
  ['bound-row', 'snapped bindings', false],
  ['follow-row', 'scroll-linked bindings', false],
  ['follow-row', 'scroll-linked bindings overwritten by a subscriber', true],
] as const) {
  test(`native tiles refresh ${source} at a fixed frame time without another commit`, async ({ page }) => {
    await page.goto('/tests/browser/native-scrolling/?kind=' + kind);
    await expect(page.locator('[data-ludic-scroll-tile="0"]')).toBeAttached();
    const result = await page.evaluate(
      ({ kind, overwrite }) => {
        const c = window.nativeScrolling;
        c.pause();
        const now = performance.now();
        const sample = () => {
          c.root.frame(now);
          const tile = document.querySelector<HTMLCanvasElement>('[data-ludic-scroll-tile="0"]');
          if (!tile) throw new Error('Missing [data-ludic-scroll-tile="0"]');
          const dpr = tile.width / 320;
          const context = tile.getContext('2d');
          if (!context) throw new Error('Missing 2d context');
          return [...context.getImageData(200 * dpr, 20 * dpr, 1, 1).data];
        };
        const before = sample(),
          committed = c.committed;
        const unsubscribe = overwrite ? c.scroll.subscribe(() => c.snap()) : undefined;
        if (kind === 'bound-row') c.snap();
        else {
          const viewport = document.querySelector<HTMLElement>('[data-ludic-scroll]');
          if (!viewport) throw new Error('Missing [data-ludic-scroll]');
          viewport.scrollTop = 40;
        }
        const after = sample();
        unsubscribe?.();
        return {
          before,
          after,
          offset: c.sampleOffset(),
          idle: c.root.frame(now + 1).nativeScroll?.copiedTiles,
          commits: c.committed - committed,
          errors: c.errors,
        };
      },
      { kind, overwrite },
    );
    expect(result).toEqual({
      before: [32, 48, 64, 255],
      after: [24, 40, 56, 255],
      offset: kind === 'bound-row' ? -40 : 40,
      idle: 0,
      commits: 0,
      errors: [],
    });
  });
}

test('a hidden row stops invalidating tiles when its longer color transition ends', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=transition-green');
  await expect(page.getByRole('button', { name: 'Row 0', exact: true })).toBeAttached();
  const start = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.pause();
    const now = performance.now();
    c.root.frame(now);
    const committed = c.committed;
    c.change('transition-hidden');
    return { now, committed };
  });
  await expect.poll(() => page.evaluate(() => window.nativeScrolling.committed)).toBeGreaterThan(start.committed);
  expect(
    await page.evaluate((now) => {
      const root = window.nativeScrolling.root;
      for (const t of [1, 65, 200]) root.frame(now + t);
      return root.frame(now + 300).nativeScroll?.copiedTiles;
    }, start.now),
  ).toBe(0);
});

test('a live browser reduction request settles active tiles even with a custom preset', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/tests/browser/native-scrolling/?kind=transition-red&follow-motion');
  await expect(page.getByRole('button', { name: 'Row 0', exact: true })).toBeAttached();
  const committed = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.pause();
    c.root.setMotion({ duration: 100, curve: [0, 0, 1, 1], reducedMotion: false });
    c.root.frame(1000);
    const revision = c.committed;
    c.change('transition-green');
    return revision;
  });
  await expect.poll(() => page.evaluate(() => window.nativeScrolling.committed)).toBeGreaterThan(committed);
  const color = () =>
    page.evaluate(() => {
      const c = window.nativeScrolling;
      c.root.frame(1001);
      const tile = document.querySelector<HTMLCanvasElement>('[data-ludic-scroll-tile]');
      if (!tile) throw new Error('Missing [data-ludic-scroll-tile]');
      const dpr = tile.width / 320;
      const context = tile.getContext('2d');
      if (!context) throw new Error('Missing 2d context');
      return [...context.getImageData(200 * dpr, 20 * dpr, 1, 1).data];
    });
  expect(await color()).toEqual([255, 0, 0, 255]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(color).toEqual([0, 255, 0, 255]);
  await page.evaluate(() => window.nativeScrolling.destroy());
  await page.emulateMedia({ reducedMotion: 'no-preference' });
});

test('only a pointer-lit ancestor requires canvas presentation', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?light=fixed');
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(1);
  await page.goto('/tests/browser/native-scrolling/?light=pointer');
  await expect(page.getByLabel('Row 0', { exact: true })).toBeAttached();
  expect(await page.evaluate(() => window.nativeScrolling.scroll.getSnapshot().mode)).toBe('canvas');
  await expect(page.locator('[data-ludic-scroll]')).toHaveCount(0);
  await page.goto('/tests/browser/native-scrolling/?kind=required&light=pointer');
  await expect
    .poll(() => page.evaluate(() => window.nativeScrolling?.errors.join(' ') ?? ''))
    .toContain('canvas presentation for pointer lighting');
});

test('native scrolling refreshes the tooltip beneath a stationary pointer', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=hover-button');
  const hint = () => page.evaluate(() => window.nativeScrolling.root.tooltips.getSnapshot()?.text);
  await page.getByRole('button', { name: 'Row 0', exact: true }).hover();
  await expect.poll(hint).toBe('Open');
  const viewport = page.locator('[data-ludic-scroll]').first();
  await viewport.evaluate((el) => {
    el.scrollTop = 100;
  });
  await expect.poll(hint).toBeUndefined();
  await viewport.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect.poll(hint).toBe('Open');
});
