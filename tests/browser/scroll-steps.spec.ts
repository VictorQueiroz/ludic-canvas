import { control, expect, test, type Page } from '../controls.ts';
import { present } from '../../src/present.ts';

const selectedText = (page: Page) => page.evaluate(() => window.nativeScrolling.root.selection?.text());

for (const mode of ['native', 'canvas']) {
  test(`smooth steps keep ${mode} keyboard and wheel ownership`, async ({ page }) => {
    await page.goto('/tests/browser/native-scrolling/?keys&steps&kind=' + (mode === 'native' ? 'required' : 'canvas'));
    const region = control(page, 'region', { name: 'Native rows' });
    await expect(region).toHaveInfo({ tabIndex: 0 });
    await region.focus();
    const result = await page.evaluate(() => {
      const { pause, root, scroll, errors } = window.nativeScrolling;
      pause();
      const frame = (now: number) => {
        root.frame(now);
        return scroll.getSnapshot().offset;
      };
      const target = document.querySelector('[data-ludic-scroll]') ?? document.querySelector('canvas');
      if (!target) throw new Error('Missing scroll surface');
      const now = performance.now();
      const pressed = !document
        .querySelector('canvas')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      const initial = frame(now);
      const handled = !target.dispatchEvent(
        new WheelEvent('wheel', {
          deltaMode: 1,
          deltaY: 2,
          clientX: 100,
          clientY: 100,
          bubbles: true,
          cancelable: true,
        }),
      );
      return { initial, pressed, handled, offset: frame(performance.now() + 1000), errors };
    });
    expect(result).toEqual({
      initial: mode === 'native' ? 48 : 0,
      pressed: true,
      handled: mode === 'canvas',
      offset: mode === 'native' ? 48 : 112,
      errors: [],
    });
  });
}

for (const action of [
  'focus',
  'editor',
  'selection',
  'input',
  'caret',
  'compositionstart',
  'compositionupdate',
  'compositionend',
]) {
  test(`a pending seek yields to ${action} on visible content`, async ({ page }) => {
    const kind =
      action === 'focus'
        ? 'canvas'
        : action === 'selection'
          ? 'canvas&step-selection'
          : action === 'editor' || action === 'caret'
            ? 'editor'
            : 'editor&editable';
    await page.goto('/tests/browser/native-scrolling/?keys&steps&kind=' + kind);
    const region = control(page, 'region', { name: 'Native rows' });
    await expect(region).toHaveInfo({ tabIndex: 0 });
    expect(
      await page.evaluate(() => {
        const { pause, scroll } = window.nativeScrolling;
        pause();
        return scroll.getSnapshot().mode;
      }),
    ).toBe('canvas');
    if (kind.startsWith('editor')) {
      const editor = control(page, 'textbox', { name: 'Editor' });
      const typing = await editor.typing();
      await expect(editor).toBeFocused();
      // Keep focus throughout: only the subsequent editor action can stop the seek.
      if (action === 'compositionupdate' || action === 'compositionend') await typing.dispatchEvent('compositionstart');
      const handled = await page
        .locator('canvas')
        .first()
        .evaluate(
          (canvas) =>
            !canvas.dispatchEvent(
              new WheelEvent('wheel', {
                bubbles: true,
                cancelable: true,
                deltaMode: 2,
                deltaY: 1,
                clientX: 40,
                clientY: 90,
              }),
            ),
        );
      expect(handled).toBe(true);
      if (action === 'editor') await editor.click();
      else if (action === 'input') {
        await page.keyboard.insertText('x');
        await expect(typing).toHaveValue(/x/);
      } else if (action === 'caret') {
        await expect(editor).toBeFocused();
        // Caret navigation belongs to the browser. The key must interrupt
        // the seek without being consumed by the surrounding scroll area.
        expect(
          await typing.evaluate((el) =>
            el.dispatchEvent(
              new KeyboardEvent('keydown', {
                key: 'ArrowLeft',
                bubbles: true,
                cancelable: true,
              }),
            ),
          ),
        ).toBe(true);
      } else await typing.dispatchEvent(action);
    } else {
      await region.focus();
      await page.keyboard.press('End');
      if (action === 'focus') {
        await page.keyboard.press('Tab');
        await expect(control(page, 'button', { name: 'Row 0', exact: true })).toBeFocused();
      } else {
        await page.mouse.move(8, 10);
        await page.mouse.down();
        await page.mouse.move(96, 10);
        await page.mouse.up();
        expect(await selectedText(page)).not.toBe('');
      }
    }
    expect(
      await page.evaluate(() => {
        const { root, scroll } = window.nativeScrolling;
        root.frame(performance.now() + 1000);
        return scroll.getSnapshot().offset;
      }),
    ).toBe(0);
  });
}

for (const endpoint of ['anchor', 'focus', 'menu', 'long press']) {
  test(`selection ownership stops a pending line step: ${endpoint}`, async ({ page, browserName, isMobile }) => {
    test.skip(browserName !== 'chromium' || !isMobile, 'Trusted touch input requires the mobile Chromium project.');
    await page.goto('/tests/browser/native-scrolling/?keys&steps&kind=canvas&step-selection');
    await expect(control(page, 'region', { name: 'Native rows' })).toHaveInfo({ tabIndex: 0 });
    await page.evaluate(() => window.nativeScrolling.pause());
    const session = await page.context().newCDPSession(page);
    const press = (x: number, y: number, id: number) =>
      session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id }] });
    const release = () => session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const canvas = page.locator('canvas').first();
    const queueStep = () =>
      canvas.evaluate((element, onPress) => {
        const step = () => {
          const handled = !element.dispatchEvent(
            new WheelEvent('wheel', {
              bubbles: true,
              cancelable: true,
              deltaMode: 1,
              deltaY: 2,
              clientX: 40,
              clientY: 90,
            }),
          );
          element.setAttribute('data-handled', String(handled));
        };
        if (onPress) element.addEventListener('pointerdown', step, { once: true });
        else step();
      }, endpoint === 'long press');
    try {
      // A step can arrive after contact but before long-press capture transfers.
      if (endpoint === 'long press') await queueStep();
      await press(120, 10, 1);
      await expect(page.locator('[data-ludic-selection-handle="focus"]')).toBeVisible();
      const selected = await selectedText(page);
      expect(selected).not.toBe('');
      if (endpoint !== 'long press') {
        await release();
        await queueStep();
        const grip =
          endpoint === 'menu'
            ? page.getByRole('menuitem', { name: 'Select all' })
            : page.locator(`[data-ludic-selection-handle="${endpoint}"]`);
        await expect(grip).toBeVisible();
        const box = present(await grip.boundingBox(), 'bounding box');
        await grip.evaluate((element) =>
          element.addEventListener(
            'pointerdown',
            (event) => {
              element.setAttribute(
                'data-captured',
                String(element.hasPointerCapture((event as PointerEvent).pointerId)),
              );
            },
            { once: true },
          ),
        );
        await press(box.x + box.width / 2, box.y + box.height / 2, 2);
        await expect(grip).toHaveAttribute('data-captured', 'true');
      }
      await expect(canvas).toHaveAttribute('data-handled', 'true');
      expect(
        await page.evaluate(() => {
          const { root, scroll, errors } = window.nativeScrolling;
          root.frame(performance.now() + 1000);
          return { offset: scroll.getSnapshot().offset, selected: root.selection?.text(), errors };
        }),
      ).toEqual({ offset: 0, selected, errors: [] });
      await release();
    } finally {
      await session.detach();
    }
  });
}

test('a wheel over a text field stops the surrounding seek and scrolls the field', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?steps&kind=editor&multiline');
  const notes = control(page, 'textbox', { name: 'Notes' });
  await expect(notes).toBeVisible();
  await expect(notes).not.toBeFocused();
  const box = await notes.boundingBox();
  const result = await page.evaluate(({ x, y, height }) => {
    const { pause, root, scroll } = window.nativeScrolling;
    pause();
    const canvas = document.querySelector('canvas');
    if (!canvas) throw new Error('Missing canvas');
    const wheel = (over: [x: number, y: number], deltaMode: number) =>
      canvas.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaMode,
          deltaY: 2,
          clientX: over[0],
          clientY: over[1],
        }),
      );
    // Below the field, then over it.
    const queued = !wheel([x + 10, y + height + 10], 1);
    const field = !wheel([x + 10, y + 10], 0);
    root.frame(performance.now() + 1000);
    return { queued, field, offset: scroll.getSnapshot().offset };
  }, box);
  expect(result).toEqual({ queued: true, field: true, offset: 0 });
  await expect(notes).toHaveInfo({ scroll: [0, 2] });
});

test('a mouse wheel glides one notch at a time, and a trackpad moves with the fingers', async ({ page }) => {
  await page.goto('/tests/browser/native-scrolling/?keys&steps&kind=canvas');
  await expect(control(page, 'region', { name: 'Native rows' })).toHaveInfo({ tabIndex: 0 });
  const result = await page.evaluate(() => {
    const { pause, root, scroll } = window.nativeScrolling;
    pause();
    const offset = (later = 0) => {
      root.frame(performance.now() + later);
      return scroll.getSnapshot().offset;
    };
    const wheel = (deltaY: number, wheelDeltaY: number) => {
      const event = new WheelEvent('wheel', {
        deltaY,
        clientX: 100,
        clientY: 100,
        bubbles: true,
        cancelable: true,
      });
      // What tells a mouse from a trackpad.
      Object.defineProperty(event, 'wheelDeltaY', { value: wheelDeltaY });
      document.querySelector('canvas')?.dispatchEvent(event);
    };
    offset();
    wheel(100, -120);
    const begun = offset();
    wheel(100, -120);
    const settled = offset(1000);
    wheel(20, -60);
    return { begun, settled, trackpad: offset(1000) };
  });
  expect(result.begun).toBeLessThan(90);
  expect(result).toMatchObject({ settled: 200, trackpad: 220 });
});
