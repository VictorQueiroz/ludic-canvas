import { expect, test, type Page } from '@playwright/test';
import type { ScrollDiagnostics } from '../../src/index.ts';
import { present } from '../../src/present.ts';

declare global {
  interface Window {
    /** Diagnostics of the first scroll region; throws when the root reports none. */
    scrollRegion(): ScrollDiagnostics;
  }
}

test.beforeEach(({ page }) =>
  page.addInitScript(() => {
    window.scrollRegion = () => {
      const region = window.nativeScrolling.root.scrollDiagnostics?.()[0];
      if (!region) throw new Error('No scroll region is reported');
      return region;
    };
  }),
);

// What native scrolling costs while the browser scrolls: tiles re-rasterized, DOM writes, and the advice the
// diagnostics give. The browser owns momentum and (on iOS) bounce; the root should touch the scroller as
// little as possible.

async function open(page: Page, kind: string) {
  await page.goto(`/tests/browser/native-scrolling/?kind=${kind}&reduced`);
  await expect(page.getByRole('button', { name: 'Row 1', exact: true })).toBeAttached();
  await expect.poll(() => page.evaluate(() => window.nativeScrolling.scroll.getSnapshot().mode)).toBe('native');
  // Settle: first paint, images resident.
  await page.evaluate(async () => {
    const c = window.nativeScrolling;
    c.pause();
    for (let i = 0; i < 30; i++) {
      c.frame();
      await new Promise((r) => setTimeout(r, 10));
    }
  });
}
/** Tiles copied by the next frame. */
const copied = async (page: Page) =>
  present(await page.evaluate(() => window.nativeScrolling.frame().nativeScroll?.copiedTiles), 'copied tiles');

test('a change outside a native scroll region leaves its tiles alone', async ({ page }) => {
  await open(page, 'outside');
  expect(await copied(page)).toBe(0);
  const before = await page.evaluate(() => window.nativeScrolling.committed);
  await page.evaluate(() => window.nativeScrolling.bump());
  await expect.poll(() => page.evaluate(() => window.nativeScrolling.committed)).toBeGreaterThan(before);
  expect(await copied(page)).toBe(0);
  expect(await page.evaluate(() => window.nativeScrolling.errors)).toEqual([]);
});

test('a static image does not re-rasterize every frame', async ({ page }) => {
  await open(page, 'image');
  for (let i = 0; i < 3; i++) expect(await copied(page)).toBe(0);
});

test('a live image redraw repaints only the tile under it, and the diagnostics say so', async ({ page }) => {
  await open(page, 'live');
  const tiles = await page.evaluate(() => document.querySelectorAll('[data-ludic-scroll-tile]').length);
  expect(tiles).toBeGreaterThan(1);
  await page.evaluate(() => window.nativeScrolling.redraw());
  expect(await copied(page)).toBe(1);
  expect(await copied(page)).toBe(0);
  // Redrawn every frame for over a second: the advice names the cause.
  const report = await page.evaluate(async () => {
    const c = window.nativeScrolling;
    const start = performance.now();
    while (performance.now() - start < 1300) {
      c.redraw();
      c.frame();
      await new Promise((r) => setTimeout(r, 16));
    }
    return window.scrollRegion();
  });
  expect(report.presentation).toBe('native');
  // Software rendering runs a few frames a second slower; every redraw is attributed to the image.
  expect(report.rasterPerSecond.causes.image).toBeGreaterThan(5);
  expect(report.advice.join(' ')).toMatch(/Re-rasterizes \d+ tiles a second \(image/);
});

test('pressing a row repaints only the tile under it', async ({ page }) => {
  await open(page, 'simple');
  const box = present(await page.locator('body > canvas').boundingBox(), 'bounding box');
  await page.mouse.move(box.x + 100, box.y + 20);
  await page.mouse.down();
  // Only the tiles under the 40 px row (plus the margin for its glow and focus ring) repaint.
  const { tileHeight, total } = await page.evaluate(() => ({
    tileHeight: parseFloat(document.querySelector<HTMLElement>('[data-ludic-scroll-tile=\"0\"]')?.style.height ?? ''),
    total: document.querySelectorAll('[data-ludic-scroll-tile]').length,
  }));
  const under = Math.floor((40 + 16) / tileHeight) + 1;
  const repainted = await copied(page);
  expect(repainted).toBeGreaterThan(0);
  expect(repainted).toBeLessThanOrEqual(under);
  expect(repainted).toBeLessThan(total);
  await page.mouse.up();
});

test('an idle native scroll region writes nothing to the DOM', async ({ page }) => {
  await open(page, 'simple');
  await expect(page.getByRole('button', { name: 'Row 1', exact: true })).toHaveAttribute('tabindex', '0');
  const writes = await page.evaluate(() => {
    const c = window.nativeScrolling;
    let mutations = 0;
    const observer = new MutationObserver((records) => (mutations += records.length));
    const host = document.querySelector('[data-ludic-scroll-host]');
    if (!host) throw new Error('Missing [data-ludic-scroll-host]');
    observer.observe(host, {
      attributes: true,
      childList: true,
      subtree: true,
    });
    for (let i = 0; i < 20; i++) c.frame();
    return new Promise<number>((resolve) =>
      setTimeout(() => {
        observer.disconnect();
        resolve(mutations);
      }, 0),
    );
  });
  expect(writes).toBe(0);
});

test('diagnostics advise a VirtualList for a long list and name what keeps a region off native scrolling', async ({
  page,
}) => {
  await open(page, 'simple');
  const native = await page.evaluate(() => window.scrollRegion());
  expect(native.presentation).toBe('native');
  expect(native.viewports).toBeGreaterThan(12);
  expect(native.advice.join(' ')).toMatch(/Prefer a VirtualList: \d+ nodes over/);

  await page.goto('/tests/browser/native-scrolling/?kind=canvas&reduced');
  await expect(page.getByRole('button', { name: 'Row 1', exact: true })).toBeAttached();
  const canvas = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.frame();
    return window.scrollRegion();
  });
  expect(canvas.presentation).toBe('canvas');
  expect(canvas.canvasReason).toBe('scrollMode "canvas"');
  expect(canvas.advice.join(' ')).toMatch(/without the browser's momentum and iOS bounce/);
});

test('a transparent pass-through overlay keeps native scrolling; a real overlap is named', async ({ page }) => {
  await open(page, 'veil');
  expect(await page.evaluate(() => window.scrollRegion().presentation)).toBe('native');
  await page.goto('/tests/browser/native-scrolling/?kind=overlap&reduced');
  await expect(page.getByRole('button', { name: 'Row 1', exact: true })).toBeAttached();
  const report = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.frame();
    return window.scrollRegion();
  });
  expect(report.presentation).toBe('canvas');
  expect(report.canvasReason).toBe('a topmost, non-overlapping scroll surface');
  expect(report.culprit).toMatch(/^"Overlay" \(view \d+ at 0,0 160x100\)$/);
  expect(report.advice.join(' ')).toMatch(/"Overlay" .* prevents it/);
});

test('a changed numeric child repaints the containing region', async ({ page }) => {
  await open(page, 'counter');
  const before = await page.evaluate(() => window.nativeScrolling.committed);
  await page.evaluate(() => window.nativeScrolling.bump());
  await expect.poll(() => page.evaluate(() => window.nativeScrolling.committed)).toBeGreaterThan(before);
  expect(await copied(page)).toBeGreaterThan(0);
});

test('flowing lines refresh tiles along their painted span', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=flow');
  await expect(page.locator('[data-ludic-scroll-tile]').nth(1)).toBeAttached();
  await page.evaluate(() => window.nativeScrolling.pause());
  await copied(page);
  expect(await copied(page)).toBeGreaterThan(1);
});

for (const kind of ['border', 'meter']) {
  test('painted ' + kind + ' overlays preserve canvas stacking', async ({ page }) => {
    await page.goto('/tests/browser/native-scrolling/?kind=' + kind + '&reduced');
    await expect(page.getByRole('button', { name: 'Row 1', exact: true })).toBeAttached();
    expect(await page.evaluate(() => window.scrollRegion().presentation)).toBe('canvas');
  });
}

for (const kind of ['pulse', 'offset-pulse'])
  test(kind + ' reaches the preceding tile across the boundary', async ({ page }) => {
    await page.goto('/tests/browser/native-scrolling/?kind=' + kind);
    await expect(page.locator('[data-ludic-scroll-tile]').nth(1)).toBeAttached();
    await page.evaluate(() => window.nativeScrolling.pause());
    await copied(page);
    expect(await copied(page)).toBeGreaterThan(1);
  });

for (const kind of ['jump', 'spill', 'glyphs']) {
  test('repaints both affected tiles for ' + kind, async ({ page }) => {
    await page.goto('/tests/browser/native-scrolling/?kind=' + kind);
    await expect(page.locator('[data-ludic-scroll-tile]').nth(1)).toBeAttached();
    const count = await page.evaluate(() => {
      const c = window.nativeScrolling;
      c.pause();
      const now = performance.now();
      c.root.frame(now);
      return c.root.frame(now + 61000).nativeScroll?.copiedTiles;
    });
    expect(count).toBeGreaterThan(1);
  });
}

test('hiding and restoring a stable subtree invalidates the native tiles', async ({ page }) => {
  await open(page, 'activity');
  expect(await copied(page)).toBe(0);
  for (let i = 0; i < 2; i++) {
    const before = await page.evaluate(() => window.nativeScrolling.committed);
    await page.evaluate(() => window.nativeScrolling.bump());
    await expect.poll(() => page.evaluate(() => window.nativeScrolling.committed)).toBeGreaterThan(before);
    expect(await copied(page)).toBeGreaterThan(0);
  }
});

for (const kind of ['activity', 'display', 'opacity']) {
  test('diagnostics omit regions hidden by ancestor ' + kind + ' until restored', async ({ page }) => {
    const canvas = kind === 'display';
    await page.goto(
      '/tests/browser/native-scrolling/?kind=visibility-' + kind + '&reduced' + (canvas ? '&canvas' : ''),
    );
    await expect(page.getByRole('button', { name: 'Row 1', exact: true })).toBeAttached();
    const modes = () =>
      page.evaluate(() => {
        const c = window.nativeScrolling;
        c.pause();
        c.frame();
        return c.root.scrollDiagnostics?.().map((region) => region.presentation);
      });
    const expected = [canvas ? 'canvas' : 'native'];
    expect(await modes()).toEqual(expected);
    for (const visible of [false, true]) {
      const before = await page.evaluate(() => {
        const c = window.nativeScrolling;
        const n = c.committed;
        c.bump();
        return n;
      });
      await expect.poll(() => page.evaluate(() => window.nativeScrolling.committed)).toBeGreaterThan(before);
      expect(await modes()).toEqual(visible ? expected : []);
    }
    expect(await page.evaluate(() => window.nativeScrolling.errors)).toEqual([]);
  });
}

test('invalidating a live image refreshes its native tile without an explicit update', async ({ page }) => {
  await open(page, 'live');
  const result = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.invalidateLive();
    const frame = c.frame();
    return { copies: frame.nativeScroll?.copiedTiles, layouts: frame.profile?.layoutPasses };
  });
  expect(result).toEqual({ copies: 1, layouts: 0 });
  expect(await copied(page)).toBe(0);
});

test('focusing a line refreshes the ring tile even when the stroke starts on another tile', async ({ page }) => {
  await open(page, 'focus-line');
  const result = await page.evaluate(() => {
    const c = window.nativeScrolling;
    const tile = () => document.querySelector('[data-ludic-scroll-tile="0"]');
    const before = tile();
    const focused = c.root.focus('line');
    c.frame();
    return { focused, replaced: Boolean(tile()) && before !== tile() };
  });
  expect(result).toEqual({ focused: true, replaced: true });
});

test('a distant flowing stroke without box effects leaves the first tile intact', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=distant-flow');
  await expect(page.locator('[data-ludic-scroll-tile]').nth(1)).toBeAttached();
  const changed = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.pause();
    const now = performance.now();
    c.root.frame(now);
    const tile = document.querySelector('[data-ludic-scroll-tile="0"]');
    if (!tile) throw new Error('Missing [data-ludic-scroll-tile="0"]');
    const copied = c.root.frame(now + 50).nativeScroll?.copiedTiles;
    return { copied, retained: tile.isConnected };
  });
  expect(changed).toEqual({ copied: 1, retained: true });
});

test('an overlapping transparent scroll viewport keeps wheel ownership on the canvas', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=overlap-scroll&reduced');
  await expect(page.getByRole('button', { name: 'Row 1', exact: true })).toBeAttached();
  const report = await page.evaluate(() => window.scrollRegion());
  expect(report.presentation).toBe('canvas');
  expect(report.culprit).toContain('Front');
  await expect(page.locator('[data-ludic-scroll-host]')).toHaveCount(0);
});

test('diagnostics omit fully clipped regions but keep partial intersections', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?kind=clipped-regions&reduced');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const c = window.nativeScrolling;
        return c?.root.scrollDiagnostics?.().map((report) => report.label);
      }),
    )
    .toEqual(['Partial clip', 'Partial viewport']);
});

for (const kind of ['cursor', 'region', 'pass-cursor']) {
  test('native stacking follows canvas hit testing for a transparent ' + kind + ' overlay', async ({ page }) => {
    await page.goto('/tests/browser/native-scrolling/?kind=' + kind + '&reduced');
    await expect(page.getByRole('button', { name: 'Row 1', exact: true })).toBeAttached();
    const report = await page.evaluate(() => window.scrollRegion());
    if (kind === 'pass-cursor') {
      expect(report.presentation).toBe('native');
    } else {
      expect(report.presentation).toBe('canvas');
      expect(report.culprit).toContain('Overlay target');
      await expect(page.locator('[data-ludic-scroll-host]')).toHaveCount(0);
    }
  });
}

for (const kind of ['stroke', 'clipped', 'glow', 'offset', 'glyphs', 'scaled']) {
  test('native stacking uses the painted footprint of an overlay ' + kind, async ({ page }) => {
    await page.goto('/tests/browser/native-scrolling/?kind=overlay-' + kind + '&reduced');
    await expect(page.getByRole('button', { name: 'Row 1', exact: true })).toBeAttached();
    const report = await page.evaluate(() => window.scrollRegion());
    expect(report.presentation).toBe(kind === 'clipped' ? 'native' : 'canvas');
    if (kind === 'stroke' || kind === 'scaled') expect(report.culprit).toContain('Overlay stroke');
  });
}

for (const pending of [false, true]) {
  test(
    'logical windows inherit pending ' + (pending ? 'commands' : 'host motion') + ' on detachment',
    async ({ page }) => {
      await open(page, 'simple');
      const before = await page.evaluate(() => {
        const c = window.nativeScrolling;
        const previous = c.committed;
        const viewport = document.querySelector<HTMLElement>('[data-ludic-scroll]');
        if (!viewport) throw new Error('Missing [data-ludic-scroll]');
        viewport.scrollTop = 128;
        c.change('logical');
        return previous;
      });
      await expect.poll(() => page.evaluate(() => window.nativeScrolling.committed)).toBeGreaterThan(before);
      const result = await page.evaluate((pending) => {
        const c = window.nativeScrolling;
        if (pending) c.scroll.scrollTo(880_000_006);
        c.frame();
        return { state: c.scroll.getSnapshot(), report: window.scrollRegion(), errors: c.errors };
      }, pending);
      expect(result.errors).toEqual([]);
      expect(result.state).toMatchObject({ mode: 'canvas', offset: pending ? 880_000_006 - 240 : 128 });
      expect(result.report.canvasReason).toContain('scrollContent');
      await expect(page.locator('[data-ludic-scroll-host]')).toHaveCount(0);
    },
  );
}

test('timeline seeks invalidate both the old and new line tiles, then settle', async ({ page }) => {
  await open(page, 'timeline');
  const copies = await page.evaluate(() => {
    const c = window.nativeScrolling;
    const handle = c.lineMotion();
    const frame = () => c.frame().nativeScroll?.copiedTiles;
    handle.seek(0);
    frame();
    handle.seek(50);
    const moved = frame();
    const still = frame();
    handle.cancel();
    return [moved, still, frame()];
  });
  expect(copies[0]).toBeGreaterThan(1);
  expect(copies[1]).toBe(0);
  expect(copies[2]).toBeGreaterThan(1);
});

test('a sliding exit refreshes the previous and destination line tiles', async ({ page }) => {
  await open(page, 'exiting-line');
  const commit = await page.evaluate(() => {
    const c = window.nativeScrolling;
    c.change('simple');
    return c.committed;
  });
  await expect.poll(() => page.evaluate(() => window.nativeScrolling.committed)).toBeGreaterThan(commit);
  const moved = await page.evaluate(() => {
    const c = window.nativeScrolling;
    const now = performance.now();
    c.root.frame(now);
    return c.root.frame(now + 500).nativeScroll?.copiedTiles;
  });
  expect(moved).toBeGreaterThan(1);
});

for (const kind of ['fill', 'blur', 'hit']) {
  test(`a retiring ${kind} overlay releases input immediately but blocks native tiles only while painting`, async ({
    page,
  }) => {
    await page.goto(`/tests/browser/native-scrolling/?kind=retire-${kind}&reduced`);
    const control = page.getByRole('button', { name: 'Retiring overlay' });
    await expect(control).toBeAttached();
    const commit = await page.evaluate(() => {
      const c = window.nativeScrolling;
      c.pause();
      c.change('simple');
      return c.committed;
    });
    await expect.poll(() => page.evaluate(() => window.nativeScrolling.committed)).toBeGreaterThan(commit);
    const sample = await page.evaluate(() => {
      const c = window.nativeScrolling;
      const start = performance.now();
      const at = (ms: number) => {
        c.root.frame(start + ms);
        const report = window.scrollRegion();
        return { mode: report.presentation, reason: report.canvasReason };
      };
      at(0);
      return at(250);
    });
    await expect(control).not.toBeAttached();
    if (kind === 'hit') expect(sample.mode).toBe('native');
    else {
      expect(sample.mode).toBe('canvas');
      expect(sample.reason).toBe(
        kind === 'blur'
          ? 'canvas presentation for overlapping backdrop samples'
          : 'a topmost, non-overlapping scroll surface',
      );
      await expect(page.locator('[data-ludic-scroll-tile]')).toHaveCount(0);
    }
    const after = await page.evaluate(() => {
      const c = window.nativeScrolling;
      const end = performance.now() + 600;
      c.root.frame(end);
      c.root.frame(end + 16);
      return { mode: window.scrollRegion().presentation, errors: c.errors };
    });
    expect(after).toEqual({ mode: 'native', errors: [] });
    await expect(page.locator('[data-ludic-scroll-tile]').first()).toBeAttached();
  });
}
