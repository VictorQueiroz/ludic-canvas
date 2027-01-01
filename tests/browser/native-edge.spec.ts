import { control, expect, test } from '../controls.ts';
import { panTouch } from './touch-pan.ts';
import { present } from '../../src/present.ts';

/** Runs in the page: the transform on the plane that holds the tiles. */
const planeTransform = (view: Element) => {
  const plane = view.querySelector('[data-ludic-scroll-tile]')?.parentElement;
  if (!plane) throw new Error('Missing scroll plane');
  return plane.style.transform;
};

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/tests/browser/elastic/?edge');
  await expect(page.locator('[data-ludic-scroll-tile]').first()).toBeAttached();
});

test('native input owns the interior while pulls, reversal and overflow preserve the tile range', async ({ page }) => {
  const viewport = page.locator('[data-ludic-scroll]');
  const trace = await viewport.evaluate((view) => {
    const tile = view.querySelector('[data-ludic-scroll-tile="0"]');
    if (!tile) throw new Error('Missing [data-ludic-scroll-tile="0"]');
    const origin = tile.getBoundingClientRect().top;
    const wheel = (deltaY: number, options: WheelEventInit = {}) =>
      !view.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY, ...options }));
    const moved = () => tile.getBoundingClientRect().top - origin;
    const height = view.scrollHeight;
    const ignored = [
      wheel(4),
      wheel(-20, { ctrlKey: true }),
      wheel(-20, { metaKey: true }),
      wheel(-20, { cancelable: false }),
    ];
    const pull = wheel(-40);
    const shown = moved();
    const extraHeight = view.scrollHeight - height;
    const reverse = wheel(10);
    const paid = moved();
    wheel(50);
    const after = view.scrollTop;
    view.scrollTop = height;
    const bottom = view.scrollTop;
    const beyond = wheel(30);
    const bottomShift = moved() + bottom;
    return { ignored, pull, shown, extraHeight, reverse, paid, after, beyond, bottomShift };
  });
  expect(trace.ignored).toEqual([false, false, false, false]);
  expect(trace.pull).toBe(true);
  expect(trace.shown).toBeGreaterThan(0);
  expect(trace.shown).toBeLessThan(40);
  expect(trace.extraHeight).toBe(0);
  expect(trace.reverse).toBe(true);
  expect(trace.paid).toBeGreaterThan(0);
  expect(trace.paid).toBeLessThan(trace.shown);
  expect(trace.after).toBe(20);
  expect(trace.beyond).toBe(true);
  expect(trace.bottomShift).toBeLessThan(0);
  await expect.poll(() => viewport.evaluate(planeTransform)).toBe('');
});

test('live reduction and teardown stop edge input and clear the actual presentation', async ({ page }) => {
  const result = await page.evaluate(() => {
    const view = document.querySelector('[data-ludic-scroll]');
    if (!view) throw new Error('Missing [data-ludic-scroll]');
    const plane = view.querySelector('[data-ludic-scroll-tile]')?.parentElement;
    if (!plane) throw new Error('Missing scroll plane');
    const { root, state } = window.elastic;
    const pull = () => !view.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, cancelable: true, bubbles: true }));
    const active = pull();
    root.frame();
    const { painted, scrollY } = state('native');
    root.setReducedMotion(true);
    root.frame();
    const reduced = plane.style.transform;
    const blocked = pull();
    root.setReducedMotion(false);
    root.frame();
    const restored = pull();
    root.destroy();
    return {
      active,
      painted,
      scrollY,
      reduced,
      blocked,
      restored,
      detached: !view.isConnected,
      after: plane.style.transform,
      disposed: pull(),
    };
  });
  expect(result).toMatchObject({
    active: true,
    scrollY: 0,
    reduced: '',
    blocked: false,
    restored: true,
    detached: true,
    after: '',
    disposed: false,
  });
  expect(result.painted).toBeLessThan(0);
});

test('touch reversal, cancel and active selection preserve ownership', async ({ page }) => {
  const view = page.locator('[data-ludic-scroll]');
  const result = await view.evaluate((view) => {
    const tile = view.querySelector('[data-ludic-scroll-tile]');
    if (!tile) throw new Error('Missing [data-ludic-scroll-tile]');
    const y = () => tile.getBoundingClientRect().top;
    const origin = y();
    const touch = (type: string, ...ys: number[]) => {
      const event = new Event('touch' + type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', { value: ys.map((clientY) => ({ clientY })) });
      return !view.dispatchEvent(event);
    };
    const selection = getSelection();
    if (!selection) throw new Error('Missing document selection');
    const output = document.querySelector('output');
    if (!output) throw new Error('Missing output');
    selection.selectAllChildren(output);
    touch('start', 30);
    const selected = touch('move', 70);
    touch('end');
    const label = selection.toString();
    selection.removeAllRanges();
    touch('start', 30, 40);
    const pinch = touch('move', 90, 110);
    touch('end');
    touch('start', 30);
    const pull = touch('move', 80);
    const before = y() - origin;
    const reverse = touch('move', 60);
    const after = y() - origin;
    touch('cancel');
    return { selected, label, pinch, pull, before, reverse, after };
  });
  expect(result).toMatchObject({ selected: false, label: 'ready', pinch: false, pull: true, reverse: true });
  expect(result.before).toBeGreaterThan(result.after);
  expect(result.after).toBeGreaterThan(0);
  await expect.poll(() => view.evaluate(planeTransform)).toBe('');
});

test('trusted touch pulls the top edge, releases and keeps interior panning native', async ({
  page,
  isMobile,
  browserName,
}) => {
  test.skip(!isMobile || browserName !== 'chromium', 'CDP touch injection');
  const view = page.locator('[data-ludic-scroll]');
  await view.evaluate((v) =>
    v.addEventListener('touchmove', (e) => {
      if (e.defaultPrevented) v.setAttribute('data-pulled', 'yes');
    }),
  );
  await panTouch(page, view, -48);
  await expect(view).toHaveAttribute('data-pulled', 'yes');
  await expect.poll(() => view.evaluate(planeTransform)).toBe('');
  await panTouch(page, view, 150);
  await expect.poll(() => view.evaluate((v) => v.scrollTop)).toBeGreaterThan(50);
});

test('a reversed touch continues scrolling until release after the browser gave up the pan', async ({ page }) => {
  const result = await page.locator('[data-ludic-scroll]').evaluate((view) => {
    const touch = (type: string, y: number) => {
      const event = new Event('touch' + type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', { value: [{ clientY: y }] });
      return !view.dispatchEvent(event);
    };
    touch('start', 80);
    touch('move', 120);
    touch('move', 70);
    const inside = touch('move', 50);
    const offset = view.scrollTop;
    touch('end', 50);
    touch('start', 100);
    const next = touch('move', 95);
    touch('end', 95);
    return { inside, offset, next };
  });
  expect(result).toEqual({ inside: true, offset: 30, next: false });
});

test('tile and control move together; a scroll command settles both without activating the control', async ({
  page,
}) => {
  const result = await page.locator('[data-ludic-scroll]').evaluate((view) => {
    const { scroll, root, presses } = window.elastic;
    const canvas = document.querySelector('canvas');
    const control = () => {
      const painted: { role: string; x: number; y: number }[] = [];
      canvas?.dispatchEvent(new CustomEvent('ludic-controls', { detail: painted }));
      const button = painted.find(({ role }) => role === 'button');
      const box = canvas?.getBoundingClientRect();
      if (!button || !box) throw new Error('Missing button');
      return { x: box.x + button.x, y: box.y + button.y };
    };
    const plane = view.querySelector('[data-ludic-scroll-tile]')?.parentElement;
    if (!plane) throw new Error('Missing scroll plane');
    const delta = () => control().y - plane.getBoundingClientRect().top;
    const click = () => {
      const { x, y } = control();
      const at = { clientX: x + 5, clientY: y + 25, detail: 1, bubbles: true, cancelable: true };
      const pointer = { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true };
      view.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
      view.dispatchEvent(new PointerEvent('pointerup', pointer));
      view.dispatchEvent(new MouseEvent('click', at));
    };
    view.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, cancelable: true, bubbles: true }));
    root.frame();
    const alignment = delta();
    click();
    const pulled = presses();
    scroll.scrollTo(20);
    root.frame();
    click();
    return { alignment, pulled, pressed: presses(), transform: plane.style.transform, offset: view.scrollTop };
  });
  expect(result.alignment).toBeCloseTo(0);
  expect(result).toMatchObject({ pulled: 0, pressed: 1, transform: '', offset: 20 });
});

test('blur, hidden pages and suspended roots unwind a held touch before accepting a new gesture', async ({ page }) => {
  const trace = await page.locator('[data-ludic-scroll]').evaluate((view) => {
    const plane = view.querySelector('[data-ludic-scroll-tile]')?.parentElement;
    if (!plane) throw new Error('Missing scroll plane');
    const { root } = window.elastic;
    const canvas = document.querySelector('canvas');
    if (!canvas) throw new Error('Missing canvas');
    const pull = () => {
      for (const type of ['touchstart', 'touchmove']) {
        const e = new Event(type, { cancelable: true, bubbles: true });
        Object.defineProperty(e, 'touches', { value: [{ clientY: type === 'touchstart' ? 40 : 80 }] });
        view.dispatchEvent(e);
      }
      return !!plane.style.transform;
    };
    const pullAfterReset = () => {
      const cleared = plane.style.transform === '';
      return cleared && pull();
    };
    const before = pull();
    window.dispatchEvent(new Event('blur'));
    const blur = pullAfterReset();
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Reflect.deleteProperty(document, 'hidden');
    const hidden = pullAfterReset();
    canvas.style.display = 'none';
    root.frame();
    const suspended = plane.style.transform;
    const disabled = pull();
    canvas.style.display = 'block';
    root.frame();
    return { before, blur, hidden, suspended, disabled, restored: pull() };
  });
  expect(trace).toEqual({ before: true, blur: true, hidden: true, suspended: '', disabled: false, restored: true });
});

test('nested scrolling falls back without leaving listeners or losing the semantic control', async ({ page }) => {
  const view = page.locator('[data-ludic-scroll]');
  const stale = present(await view.elementHandle(), 'stale element');
  const action = control(page, 'button', { name: 'Action' });
  await expect(action).toHaveCount(1);
  await view.evaluate((v) =>
    v.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, cancelable: true, bubbles: true })),
  );
  await page.evaluate(() => window.elastic.render(true));
  await expect(view).toHaveCount(0);
  await expect(action).toHaveCount(1);
  expect(
    await stale.evaluate((v) =>
      v.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, cancelable: true, bubbles: true })),
    ),
  ).toBe(true);
  await page.evaluate(() => window.elastic.render());
  await expect(view).toHaveCount(1);
  await expect(control(page, 'button', { name: 'Action' })).toHaveCount(1);
  expect(
    await view.evaluate((v) =>
      v.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, cancelable: true, bubbles: true })),
    ),
  ).toBe(false);
});
