import { control, test, expect } from '../controls.ts';
import { present } from '../../src/present.ts';

declare global {
  interface Window {
    /** Everything the fixture recorded for the form in #first; throws while it is not mounted. */
    firstForm(): {
      root: Window['editing']['roots'][number];
      controls: Window['editing']['controls'][string];
      handle: Window['editing']['handles'][string];
      values: Window['editing']['values'][string];
      edits: string[];
      editor(): NonNullable<Window['editing']['handles'][string]['current']>;
    };
    detachedEditor: Element;
    /** Where the last text that was drawn ends, and the last rectangle starts. */
    inked: { text: number; rect: number };
    pictures: Set<unknown>;
    /** Where the caret was drawn last. */
    caret: number[];
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.firstForm = () => {
      const { editing } = window;
      const [root] = editing.roots;
      const { first: controls } = editing.controls;
      const { first: handle } = editing.handles;
      const { first: values } = editing.values;
      const { first: edits } = editing.edits;
      if (!root || !controls || !handle || !values || !edits) throw new Error('The first form is not mounted');
      const editor = () => {
        if (!handle.current) throw new Error('The first editor is not mounted');
        return handle.current;
      };
      return { root, controls, handle, values, edits, editor };
    };
  });
  // The browser captures only pointers that exist, and some tests dispatch their own.
  await page.addInitScript(() => {
    const capture = HTMLCanvasElement.prototype.setPointerCapture;
    HTMLCanvasElement.prototype.setPointerCapture = function (id) {
      if (id !== 7) capture.call(this, id);
    };
  });
  await page.goto('/tests/browser/editing/');
  await expect(control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true })).toBeVisible();
  await expect(control(page.locator('#second'), 'textbox', { name: 'Player name', exact: true })).toBeVisible();
});
test.afterEach(async ({ page }) => {
  if (!page || page.isClosed()) return;
  expect(await page.evaluate(() => window.editing.errors)).toEqual([]);
});

test('typing keeps the caret and undo across controlled frame updates', async ({ page }) => {
  const first = page.locator('#first');
  const name = control(first, 'textbox', { name: 'Player name', exact: true });
  await expect(page.locator('input, textarea')).toHaveCount(0);
  await name.click();
  await name.press('End');
  await name.pressSequentially('x');
  await expect(name).toHaveValue('Adax');
  await name.press('ControlOrMeta+z');
  await expect(name).toHaveValue('Ada');
  // Establish the same caret position independently of platform-specific Home bindings.
  await (await name.typing()).evaluate((el) => (el as HTMLInputElement).setSelectionRange(1, 1));
  await name.pressSequentially('bc');
  await expect(name).toHaveInfo({ value: 'Abcda', selection: [3, 3] });
  await expect(page.locator('input, textarea')).toHaveCount(1);
  await expect(control(page.locator('#second'), 'textbox', { name: 'Player name', exact: true })).toHaveValue('Ada');
  expect(await page.evaluate(() => window.firstForm().values.hotkeys)).toBe(0);
  expect(await page.evaluate(() => window.editing.bubbledKeys)).toBe(0);
});

test('external resets, rejected edits, readonly, errors and disabled state follow props', async ({ page }) => {
  const name = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  await name.fill('Captain');
  await page.evaluate(() => window.firstForm().controls.reset('Reset'));
  await expect(name).toHaveValue('Reset');
  // Returning to a previously emitted string is a new edit after an external reset.
  await name.fill('Captain');
  await expect(name).toHaveValue('Captain');
  await page.evaluate(() => window.firstForm().controls.reset('Reset'));
  await expect(name).toHaveValue('Reset');
  await page.evaluate(() => window.firstForm().controls.reject(true));
  await name.press('End');
  await name.pressSequentially('x');
  await expect(name).toHaveValue('Reset');
  await page.evaluate(() => {
    const c = window.firstForm().controls;
    c.readonly(true);
    c.error('Choose a different name');
  });
  await expect(name).toHaveInfo({ readOnly: true });
  await name.pressSequentially('q');
  await expect(name).toHaveValue('Reset');
  await page.evaluate(() => window.firstForm().controls.disable(true));
  await expect(name).toBeDisabled();
  expect(await page.evaluate(() => window.firstForm().editor().focus())).toBe(false);
});

test('synthetic composition preserves drafts, ignores IME Escape and defers external resets', async ({ page }) => {
  const name = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  const typing = await name.typing();
  await typing.evaluate((el) => {
    const input = el as HTMLInputElement;
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    input.value = 'に';
    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'に', isComposing: true }));
  });
  await expect(name).toHaveValue('に');
  await page.evaluate(() => window.firstForm().controls.reset('External'));
  await expect.poll(() => page.evaluate(() => window.firstForm().values.name)).toBe('External');
  // Wait for the frame to observe the new prop; the composing native draft stays untouched.
  await expect(typing).toHaveValue('に');
  await expect(name).toHaveValue('に');
  await typing.evaluate((el) =>
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'に' })),
  );
  await expect(name).toHaveValue('External');
  await control(page.locator('#first'), 'button', { name: 'Open editor', exact: true }).press('Enter');
  const dialog = control(page.locator('#first'), 'dialog', { name: 'Edit profile', exact: true });
  const editor = control(page.locator('#first'), 'textbox', { name: 'Dialog name', exact: true });
  await expect(editor).toBeFocused();
  await (
    await editor.typing()
  ).evaluate((el) => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape', isComposing: true }));
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  });
  await expect(dialog).toBeAttached();
  await editor.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('native editors join modal Tab order, nested focus return and background isolation', async ({ page }) => {
  const first = page.locator('#first');
  await control(first, 'button', { name: 'Open editor', exact: true }).press('Enter');
  const dialog = control(first, 'dialog', { name: 'Edit profile', exact: true });
  const editor = control(first, 'textbox', { name: 'Dialog name', exact: true });
  await expect(editor).toBeFocused();
  await expect(control(first, 'textbox', { name: 'Player name', exact: true })).toHaveCount(0);
  await expect(control(page.locator('#second'), 'textbox', { name: 'Player name', exact: true })).toBeEnabled();
  await editor.press('Shift+Tab');
  await expect(control(first, 'button', { name: 'Close editor', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(editor).toBeFocused();
  await editor.press('Tab');
  const nestedTrigger = control(first, 'button', { name: 'Nested editor', exact: true });
  await expect(nestedTrigger).toBeFocused();
  await nestedTrigger.press('Enter');
  await expect(control(first, 'textbox', { name: 'Nested name', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(nestedTrigger).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(control(first, 'button', { name: 'Open editor', exact: true })).toBeFocused();
});

test('a dialog opened by clicking the focused control returns focus to it, as VoiceOver needs in Safari', async ({
  page,
}) => {
  const first = page.locator('#first');
  const trigger = control(first, 'button', { name: 'Open editor', exact: true });
  const editor = control(first, 'textbox', { name: 'Dialog name', exact: true });
  const box = present(await trigger.boundingBox(), 'button');
  const click = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  // VoiceOver focuses the control, then clicks the mouse there. The click reaches the canvas.
  await trigger.focus();
  await click();
  await expect(editor).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  // A click on a control without focus leaves the canvas as the place to return to, for games that read its keys.
  await control(first, 'textbox', { name: 'Player name', exact: true }).focus();
  await click();
  await expect(editor).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(first.locator('canvas')).toBeFocused();
});

test('imperative focus reveals clipped fields and geometry follows transforms and text scale', async ({ page }) => {
  const first = page.locator('#first');
  const name = control(first, 'textbox', { name: 'Player name', exact: true });
  await page.evaluate(() => {
    window.firstForm().controls.transform(0.75);
    window.firstForm().root.setTextScale(1.25);
  });
  expect(await page.evaluate(() => window.firstForm().root.focus('last'))).toBe(true);
  const last = control(first, 'textbox', { name: 'Last field', exact: true });
  await expect(last).toBeFocused();
  expect(await page.evaluate(() => window.firstForm().editor().select())).toBe(true);
  await expect(name).toBeFocused();
  await expect(name).toHaveInfo({ selection: [0, 3] });
  // The input method finds the caret through the element, so it lies where the field is painted.
  const typing = await name.typing();
  await expect(typing).toHaveCSS('font-size', '20px');
  await expect.poll(async () => present(await typing.boundingBox(), 'input').height).toBeCloseTo(33, 0);
  const [element, painted] = [present(await typing.boundingBox(), 'input'), await name.boundingBox()];
  for (const side of ['x', 'y', 'width', 'height'] as const) expect(element[side]).toBeCloseTo(painted[side], 0);
});

test('multiline edits stay native, while single-line Enter requests submit once', async ({ page }) => {
  const first = page.locator('#first'),
    notes = control(first, 'textbox', { name: 'Notes', exact: true });
  await notes.fill('First');
  await notes.press('End');
  await notes.press('Enter');
  await notes.pressSequentially('Second');
  await expect(notes).toHaveValue('First\nSecond');
  expect(await page.evaluate(() => window.firstForm().values.submits)).toBe(0);
  await control(first, 'textbox', { name: 'Player name', exact: true }).press('Enter');
  await expect.poll(() => page.evaluate(() => window.firstForm().values.submits)).toBe(1);
});

test('removing a focused field and destroying one root releases elements, handles and callbacks', async ({ page }) => {
  const first = page.locator('#first'),
    name = control(first, 'textbox', { name: 'Player name', exact: true });
  await (
    await name.typing()
  ).evaluate((el) => {
    window.detachedEditor = el;
  });
  await page.evaluate(() => window.firstForm().controls.show(false));
  await expect(name).toHaveCount(0);
  expect(await page.evaluate(() => window.firstForm().handle.current)).toBeNull();
  const edits = await page.evaluate(() => window.firstForm().edits.length);
  await page.evaluate(() => {
    const el = window.detachedEditor;
    if (!(el instanceof HTMLInputElement)) throw new Error('Missing detached editor');
    el.value = 'Detached';
    el.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  expect(await page.evaluate(() => window.firstForm().edits.length)).toBe(edits);
  await page.evaluate(() => window.firstForm().controls.show(true));
  await expect(name).toHaveValue('Ada');
  await page.evaluate(() => window.editing.destroy(0));
  await expect(first.locator('[data-ludic-editor]')).toHaveCount(0);
  await expect(first.locator('[data-ludic-canvas]')).toHaveCount(0);
  const other = control(page.locator('#second'), 'textbox', { name: 'Player name', exact: true });
  await other.fill('Still alive');
  await expect(other).toHaveValue('Still alive');
});

test('native clipboard paste and its undo update the controlled value', async ({ page, context, browserName }) => {
  test.skip(
    browserName !== 'chromium',
    'Clipboard permissions are acquired only for Chromium; other engines retain editing coverage.',
  );
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const name = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  await page.evaluate(() => navigator.clipboard.writeText('Pasted name'));
  await name.click();
  await name.press('ControlOrMeta+a');
  await name.press('ControlOrMeta+v');
  await expect(name).toHaveValue('Pasted name');
  await name.press('ControlOrMeta+z');
  await expect(name).toHaveValue('Ada');
});

test('native maxLength and zero-size suspension preserve the mounted field', async ({ page }) => {
  const name = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  await name.fill('');
  await page.keyboard.insertText('x'.repeat(45));
  await expect(name).toHaveValue('x'.repeat(40));
  const canvas = page.locator('#first canvas');
  await canvas.evaluate((el) => {
    el.style.width = '0px';
  });
  await expect(page.locator('#first [data-ludic-editor]')).toBeHidden();
  await canvas.evaluate((el) => {
    el.style.width = '360px';
  });
  await expect(name).toBeVisible();
  await expect(name).toBeEnabled();
  await expect(name).toHaveValue('x'.repeat(40));
});

test('hiding a mounted field keeps its text and follows native undo behavior', async ({ page }) => {
  // Establish this engine's ordinary undo behavior across blur/hide/disable.
  await page.evaluate(() => {
    const reference = document.createElement('input');
    reference.id = 'native-reference';
    reference.value = 'Ada';
    document.body.appendChild(reference);
  });
  const reference = page.locator('#native-reference');
  await reference.focus();
  await reference.press('End');
  await reference.pressSequentially('x');
  await reference.evaluate((el) => {
    const input = el as HTMLInputElement;
    input.blur();
    input.disabled = true;
    input.style.visibility = 'hidden';
  });
  await expect(reference).toBeHidden();
  await reference.evaluate((el) => {
    const input = el as HTMLInputElement;
    input.disabled = false;
    input.style.visibility = 'visible';
  });
  await reference.focus();
  await reference.press('ControlOrMeta+z');
  const nativeUndo = await reference.inputValue();
  await reference.evaluate((el) => el.remove());
  const name = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  await name.click();
  await name.press('End');
  await name.pressSequentially('x');
  await expect(name).toHaveValue('Adax');
  await page.evaluate(() => window.firstForm().controls.hide(true));
  await expect(name).toHaveCount(0);
  expect(await page.evaluate(() => window.firstForm().editor().focus())).toBe(false);
  await page.evaluate(() => window.firstForm().controls.hide(false));
  await expect(name).toHaveValue('Adax');
  await name.focus();
  await name.press('ControlOrMeta+z');
  await expect(name).toHaveValue(nativeUndo);
});

test('editor hover refreshes ancestor tooltips without moving the pointer', async ({ page }) => {
  const field = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  const hint = () => page.evaluate(() => window.firstForm().root.tooltips.getSnapshot()?.text);
  await field.hover();
  await expect.poll(hint).toBe('Ada');
  await page.evaluate(() => window.firstForm().controls.reset('Updated'));
  await expect.poll(hint).toBe('Updated');
  await field.click();
  await expect.poll(hint).toBeUndefined();
});

test('a touch press on an editor dismisses mouse hints through moves and repaint', async ({ page }) => {
  const field = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  const hint = () => page.evaluate(() => window.firstForm().root.tooltips.getSnapshot()?.text);
  await field.hover();
  await expect.poll(hint).toBe('Ada');
  const box = present(await field.boundingBox(), 'bounding box');
  const touch = {
    pointerType: 'touch',
    pointerId: 7,
    isPrimary: true,
    button: 0,
    buttons: 1,
    clientX: box.x + 12,
    clientY: box.y + 12,
  };
  const canvas = page.locator('#first canvas');
  await canvas.dispatchEvent('pointerdown', touch);
  expect(await hint()).toBeUndefined();
  await canvas.dispatchEvent('pointermove', { ...touch, clientX: box.x + 22 });
  await page.evaluate(() => window.firstForm().controls.reset('Updated'));
  await expect(field).toHaveValue('Updated');
  expect(await hint()).toBeUndefined();
  await canvas.dispatchEvent('pointerup', { ...touch, buttons: 0 });
  await page.mouse.move(2, 2);
  await field.hover();
  await expect.poll(hint).toBe('Updated');
});

test('a pressed tooltip stays dismissed across the editor and its painted container', async ({ page }) => {
  const field = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  const hint = () => page.evaluate(() => window.firstForm().root.tooltips.getSnapshot()?.text);
  await field.hover();
  await expect.poll(hint).toBe('Ada');
  await field.click();
  await expect.poll(hint).toBeUndefined();
  const box = present(await field.boundingBox(), 'bounding box');
  const x = box.x + box.width / 2,
    y = box.y + box.height + 24;
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, { x, y })).toBe('CANVAS');
  await page.mouse.move(x, y);
  expect(await hint()).toBeUndefined();
  await field.hover();
  expect(await hint()).toBeUndefined();
  await page.mouse.move(2, 2);
  await page.mouse.move(x, y);
  await expect.poll(hint).toBe('Ada');
});

test('small fields on touch surfaces type into an element with a focus-safe CSS font', async ({ page }) => {
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  await page.evaluate(() => window.firstForm().root.setTextScale(0.75));
  for (const label of ['Player name', 'Notes']) {
    const field = control(page.locator('#first'), 'textbox', { name: label, exact: true });
    const typing = await field.typing();
    await expect(typing).toHaveCSS('font-size', coarse ? '16px' : '12px');
    // On a touch screen the element's font was as large before, so wait for the size of the field.
    await expect(async () => {
      const [element, painted] = [present(await typing.boundingBox(), 'input'), await field.boundingBox()];
      for (const side of ['x', 'y', 'width', 'height'] as const) expect(element[side]).toBeCloseTo(painted[side], 0);
    }).toPass({ timeout: 5000 });
    // A finger and the platform's handles go by the element's own text, so it scrolls as far as the painted text.
    await field.fill(label === 'Notes' ? 'line\n'.repeat(20) : 'W'.repeat(40));
    const [left = 0, top = 0] = (await field.info()).scroll ?? [];
    expect(Math.max(left, top)).toBeGreaterThan(50);
    const scrolled = await typing.evaluate((input) => [input.scrollLeft, input.scrollTop]);
    expect((scrolled[0] ?? NaN) * (coarse ? 0.75 : 1)).toBeCloseTo(left, -0.5);
    expect((scrolled[1] ?? NaN) * (coarse ? 0.75 : 1)).toBeCloseTo(top, -0.5);
  }
});

test('a small field that grows keeps its input scrolled as far as its picture', async ({ page }) => {
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  test.skip(!coarse, 'Only there is the text of the input larger than the picture.');
  const name = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  await page.evaluate(() => window.firstForm().root.setTextScale(0.75));
  await name.fill('W'.repeat(40));
  const typing = await name.typing();
  /** How far the text of the input is from the painted one, in painted pixels. */
  const apart = async (factor: number) => {
    const [painted = 0] = (await name.info()).scroll ?? [];
    expect(painted).toBeGreaterThan(50);
    return Math.abs((await typing.evaluate((input) => input.scrollLeft)) / factor - painted);
  };
  // Safari's input can scroll a few pixels less than the picture.
  await expect.poll(() => apart(16 / 12)).toBeLessThan(4);
  await page.evaluate(() => window.firstForm().root.setTextScale(1.25));
  await expect(typing).toHaveCSS('font-size', '20px');
  await expect.poll(() => apart(1)).toBeLessThan(4);
});

test('a selection goes on while the pointer rests outside the field, until its release', async ({ page }) => {
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  test.skip(coarse, 'The input takes the pointer there, and the browser selects in it.');
  const notes = control(page.locator('#first'), 'textbox', { name: 'Notes', exact: true });
  const text = 'line\n'.repeat(60);
  await notes.fill(text);
  // No key goes to the start of a text on every platform.
  const typing = await notes.typing();
  const place = (at: number) =>
    typing.evaluate((input, at) => {
      if (input instanceof HTMLTextAreaElement) input.setSelectionRange(at, at);
    }, at);
  await place(0);
  await expect(notes).toHaveInfo({ selection: [0, 0], scroll: [0, 0] });
  const box = await notes.boundingBox();
  await page.mouse.move(box.x + 11, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 11, box.y + box.height + 6, { steps: 3 });
  // The pointer does not move from here on.
  const end = async () => (await notes.info()).selection?.[1] ?? 0;
  const first = await end();
  await expect.poll(end).toBeGreaterThan(first + 30);
  await page.mouse.up();
  const released = await end();
  expect(released).toBeLessThan(text.length);
  await page.waitForTimeout(300);
  expect(await end()).toBe(released);
});

test('the text of a removed field does not stay in the page', async ({ page }) => {
  await page.evaluate(() => window.firstForm().controls.mask(true));
  const name = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  await name.fill('secret');
  const typing = page.locator('#first input');
  await expect(typing).toHaveValue('secret');
  await page.evaluate(() => window.firstForm().controls.show(false));
  await expect(name).toHaveCount(0);
  await expect(typing).toHaveValue('');
});

for (const lost of ['pointer capture', 'the window'] as const)
  test(`losing ${lost} ends a selection with the mouse`, async ({ page }) => {
    const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
    test.skip(coarse, 'The input takes the pointer there, and the browser selects in it.');
    const notes = control(page.locator('#first'), 'textbox', { name: 'Notes', exact: true });
    await notes.fill('alpha beta gamma delta');
    const box = await notes.boundingBox();
    await page.evaluate(() =>
      document.addEventListener('pointerdown', (event) => (document.body.dataset.pointer = String(event.pointerId)), {
        capture: true,
      }),
    );
    await page.mouse.move(box.x + 11, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + 20, { steps: 3 });
    const { selection } = await notes.info();
    expect(selection?.[1]).toBeGreaterThan(0);
    if (lost === 'the window') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    else
      await page.evaluate(() => {
        document.querySelector('#first canvas')?.releasePointerCapture(Number(document.body.dataset.pointer));
      });
    await page.mouse.move(box.x + 100, box.y + 20, { steps: 3 });
    await expect(notes).toHaveInfo({ selection });
    await page.mouse.up();
  });

test('the wheel scrolls the focused input as far as the painted text', async ({ page }) => {
  const notes = control(page.locator('#first'), 'textbox', { name: 'Notes', exact: true });
  const typing = await notes.typing();
  await notes.fill('line\n'.repeat(20));
  const before = (await notes.info()).scroll?.[1] ?? 0;
  const { x, y } = await notes.boundingBox();
  await page.evaluate(
    ([clientX, clientY]) =>
      document
        .querySelector('#first canvas')
        ?.dispatchEvent(new WheelEvent('wheel', { clientX, clientY, deltaY: -60, bubbles: true, cancelable: true })),
    [x + 40, y + 40] as const,
  );
  await expect.poll(async () => (await notes.info()).scroll?.[1]).toBeCloseTo(before - 60, -0.5);
  const top = (await notes.info()).scroll?.[1] ?? NaN;
  expect(await typing.evaluate((input) => input.scrollTop)).toBeCloseTo(top, -0.5);
});

test('the painted text follows a finger that scrolls the focused field', async ({ page, isMobile, browserName }) => {
  test.skip(
    !isMobile || browserName !== 'chromium',
    'Only Chromium as a phone lets a test swipe, and elsewhere the canvas takes the pointer.',
  );
  await page.evaluate(() => window.firstForm().root.setTextScale(0.75));
  const notes = control(page.locator('#first'), 'textbox', { name: 'Notes', exact: true });
  const typing = await notes.typing();
  await notes.fill('line\n'.repeat(40));
  const scroll = async () => (await notes.info()).scroll?.[1] ?? NaN;
  const before = await scroll();
  const { x, y } = await notes.boundingBox();
  const session = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove', dy: number) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x: x + 40, y: y + 20 + dy }] });
  await touch('touchStart', 0);
  for (let dy = 10; dy <= 60; dy += 10) await touch('touchMove', dy);
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(scroll).toBeLessThan(before - 30);
  await page.waitForTimeout(200);
  const native = await typing.evaluate((input) => input.scrollTop);
  // The input has letters of 16 pixels over the field's 12.
  expect(native * 0.75).toBeCloseTo(await scroll(), -0.5);
  await expect(notes).toBeFocused();
  // Typing brings the caret back.
  await page.keyboard.type('x');
  await expect.poll(scroll).toBeGreaterThan(before - 5);
});

test('the painted text follows its input away and back again', async ({ page }) => {
  const notes = control(page.locator('#first'), 'textbox', { name: 'Notes', exact: true });
  const typing = await notes.typing();
  await notes.fill('line\n'.repeat(40));
  const scroll = async () => (await notes.info()).scroll?.[1] ?? NaN;
  await expect.poll(scroll).toBeGreaterThan(200);
  const before = await scroll();
  const start = await typing.evaluate((input) => input.scrollTop);
  for (const by of [-100, 0]) {
    await typing.evaluate((input, top) => input.scrollTo({ top }), start + by);
    await expect.poll(async () => Math.abs((await scroll()) - before - by)).toBeLessThan(3);
  }
});

test('a field that is left can hand the focus to another one', async ({ page }) => {
  await page.evaluate(() => window.firstForm().controls.pass(true));
  const name = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  const last = control(page.locator('#first'), 'textbox', { name: 'Last field', exact: true });
  await name.focus();
  await expect(name).toBeFocused();
  await page.evaluate(() => window.firstForm().editor().blur());
  await expect(last).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expect(last).toHaveValue('Last!');
});

test('a field in a shadow root is pressed, typed into and left', async ({ page }) => {
  await page.goto('/tests/browser/editing/?shadow');
  const [first, second] = [page.locator('#first canvas'), page.locator('#second canvas')];
  const name = control(first, 'textbox', { name: 'Player name', exact: true });
  await name.click();
  await expect(name).toBeFocused();
  await page.keyboard.type(' Lovelace');
  await expect(name).toHaveValue('Ada Lovelace');
  // The input says where the caret is now.
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(name).toHaveInfo({ selection: [11, 12] });
  await page.keyboard.press('Tab');
  await expect(name).not.toBeFocused();
  const other = control(second, 'textbox', { name: 'Player name', exact: true });
  await name.click();
  await other.click();
  await expect(other).toBeFocused();
  await expect(name).not.toBeFocused();
  await page.keyboard.type('!');
  await expect(other).toHaveValue('Ada!');
  await expect(name).toHaveValue('Ada Lovelace');
});

test('a press in a password never lands inside a character', async ({ page }) => {
  await page.evaluate(() => {
    window.firstForm().controls.mask(true);
    window.firstForm().controls.reset('\u{1f600}x');
  });
  const name = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  await expect(name).toHaveValue('\u{1f600}x');
  const box = await name.boundingBox();
  const places = new Set<number | undefined>();
  const press = async (x: number) => {
    await page.mouse.click(box.x + x, box.y + box.height / 2);
    await expect(name).toBeFocused();
  };
  // On touch the first answer can still be the place from before, so go over it again until all were seen.
  for (let round = 0; round < 4 && places.size < 3; round++)
    for (let x = 8; x < 50; x += 3) {
      // Two presses so close together would be a double click, which selects the word.
      await press(box.width - 12);
      await expect(name).toHaveInfo({ selection: [3, 3] });
      await press(x);
      places.add((await name.info()).selection?.[0]);
    }
  expect([...places].sort()).toEqual([0, 2, 3]);
});

test('a caret that the browser puts inside a character of a password moves on to its edge', async ({ page }) => {
  await page.evaluate(() => {
    window.firstForm().controls.mask(true);
    window.firstForm().controls.reset('a\u{1f600}x');
  });
  const name = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  const typing = await name.typing();
  const place = async (at: number) => {
    await typing.evaluate((input, at) => {
      if (input instanceof HTMLInputElement) input.setSelectionRange(at, at);
    }, at);
  };
  // WebKit's arrow keys go through both halves. Either way the caret has to get past them.
  for (const [from, to] of [
    [1, 3],
    [3, 1],
  ] as const) {
    await place(from);
    await expect(name).toHaveInfo({ selection: [from, from] });
    await place(2);
    await expect(name).toHaveInfo({ selection: [to, to] });
    expect(await typing.evaluate((input) => (input instanceof HTMLInputElement ? input.selectionStart : -1))).toBe(to);
  }
});

test('hints stay dismissed when the browser says that the pointer left for what is around the canvas', async ({
  page,
}) => {
  const field = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  test.skip(!coarse, 'Only there does the input take the pointer.');
  const hint = () => page.evaluate(() => window.firstForm().root.tooltips.getSnapshot()?.text);
  await field.hover();
  await expect.poll(hint).toBe('Ada');
  await field.click();
  await expect.poll(hint).toBeUndefined();
  const { x, y, width, height } = await field.boundingBox();
  const at = { clientX: x + width / 2, clientY: y + height / 2 };
  // WebKit does, as the input appears under the mouse, before it goes on to the input.
  await page.locator('#first canvas').evaluate((canvas, at) => {
    const relatedTarget = canvas.parentElement;
    const event = new PointerEvent('pointerleave', { ...at, relatedTarget, pointerType: 'mouse', isPrimary: true });
    canvas.dispatchEvent(event);
  }, at);
  await page.mouse.move(at.clientX, y + height + 24);
  expect(await hint()).toBeUndefined();
});

test('the caret follows the drawn letters where a canvas cannot space them itself', async ({ page }) => {
  await page.addInitScript(() => {
    const { prototype } = CanvasRenderingContext2D;
    Reflect.deleteProperty(prototype, 'letterSpacing');
    const { fillText, fillRect } = prototype;
    window.inked = { text: 0, rect: 0 };
    prototype.fillText = function (text, x, y) {
      window.inked.text = x + this.measureText(text).width;
      fillText.call(this, text, x, y);
    };
    prototype.fillRect = function (x, y, width, height) {
      window.inked.rect = x;
      fillRect.call(this, x, y, width, height);
    };
  });
  await page.reload();
  await expect(control(page.locator('#first'), 'textbox', { name: 'Last field', exact: true })).toHaveValue('Last');
  await page.evaluate(() => window.firstForm().controls.space(3));
  const last = control(page.locator('#first'), 'textbox', { name: 'Last field', exact: true });
  // These move closer together when they are drawn as one.
  await last.fill('AVAVAVAV');
  await last.press('End');
  await expect.poll(() => page.evaluate(() => window.inked.rect - window.inked.text)).toBeCloseTo(3, 1);
});

test('the caret shows at the end of a wrapped row that it was sent to', async ({ page, browserName }) => {
  await page.evaluate(() => {
    const { fillRect } = CanvasRenderingContext2D.prototype;
    window.caret = [];
    CanvasRenderingContext2D.prototype.fillRect = function (x, y, width, height) {
      if (width === 1) window.caret = [x, y];
      fillRect.call(this, x, y, width, height);
    };
  });
  const notes = control(page.locator('#first'), 'textbox', { name: 'Notes', exact: true });
  await notes.fill('m'.repeat(200));
  const typing = await notes.typing();
  const place = (at: number) =>
    typing.evaluate((input, at) => {
      if (input instanceof HTMLTextAreaElement) input.setSelectionRange(at, at);
    }, at);
  await place(0);
  await expect(notes).toHaveInfo({ selection: [0, 0], scroll: [0, 0] });
  const caret = () => page.evaluate(() => window.caret);
  await expect.poll(async () => (await caret())[1]).toBeLessThan(20);
  const [left = 0, top = 0] = await caret();
  await page.keyboard.press(browserName === 'webkit' ? 'Meta+ArrowRight' : 'End');
  await expect.poll(async () => (await caret())[0]).toBeGreaterThan(left + 50);
  expect((await caret())[1]).toBe(top);
  const [end = 0] = (await notes.info()).selection ?? [];
  // The same place, from elsewhere, is where the next row starts. Browsers differ in where arrow keys go from here.
  await page.keyboard.press('ArrowLeft');
  await place(0);
  await expect(notes).toHaveInfo({ selection: [0, 0] });
  await place(end);
  await expect(notes).toHaveInfo({ selection: [end, end] });
  await expect.poll(async () => (await caret())[1]).toBeGreaterThan(top);
  const box = await notes.boundingBox();
  await page.mouse.click(box.x + box.width - 4, box.y + 20);
  await expect(notes).toHaveInfo({ selection: [end, end] });
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  // There the browser places it, and does not tell on which row.
  if (!coarse) await expect.poll(async () => (await caret())[1]).toBe(top);
});

test('a wheel that counts in pages scrolls a field by its height', async ({ page }) => {
  const notes = control(page.locator('#first'), 'textbox', { name: 'Notes', exact: true });
  await notes.fill('line\n'.repeat(60));
  await notes.hover();
  const top = async () => (await notes.info()).scroll?.[1] ?? 0;
  const before = await top();
  const { x, y, width, height } = await notes.boundingBox();
  const turn = { deltaY: -1, deltaMode: 2, clientX: x + width / 2, clientY: y + height / 2 };
  await page.evaluate((turn) => {
    const event = new WheelEvent('wheel', { ...turn, bubbles: true, cancelable: true });
    document.elementFromPoint(turn.clientX, turn.clientY)?.dispatchEvent(event);
  }, turn);
  await expect.poll(async () => before - (await top())).toBeCloseTo(height, 0);
});

test('text after a tab shows where the browser puts it in its own fields', async ({ page }) => {
  const notes = control(page.locator('#first'), 'textbox', { name: 'Notes', exact: true });
  const text = 'ab\tcd\t\te';
  await notes.fill(text);
  const typing = await notes.typing();
  const places = await typing.evaluate((input, text) => {
    const { fontFamily, fontSize, letterSpacing, width } = getComputedStyle(input);
    const factor = input.getBoundingClientRect().width / parseFloat(width);
    const own = document.createElement('div');
    Object.assign(own.style, { position: 'absolute', whiteSpace: 'pre-wrap', fontFamily, fontSize, letterSpacing });
    own.textContent = text;
    document.body.append(own);
    const range = document.createRange();
    const at = (offset: number) => {
      range.setStart(own.firstChild ?? own, offset);
      range.setEnd(own.firstChild ?? own, offset + 1);
      return (range.getBoundingClientRect().left - own.getBoundingClientRect().left) * factor;
    };
    const found = [3, 7].map((offset) => [offset, at(offset)] as const);
    own.remove();
    return found;
  }, text);
  const box = await notes.boundingBox();
  for (const [offset, x] of places) {
    for (const aside of [-3, 2]) {
      await page.mouse.click(box.x + 10 + x + aside, box.y + 20);
      await expect(notes).toHaveInfo({ selection: [offset, offset] });
      // Two presses at one place would select a word.
      await page.mouse.click(box.x + 11, box.y + 20);
      await expect(notes).toHaveInfo({ selection: [0, 0] });
    }
  }
});

test('a field measures its text with its own font after another one was drawn', async ({ page }) => {
  const notes = control(page.locator('#first'), 'textbox', { name: 'Notes', exact: true });
  const last = control(page.locator('#first'), 'textbox', { name: 'Last field', exact: true });
  const box = await notes.boundingBox();
  const places: unknown[] = [];
  for (const between of [false, true]) {
    await notes.fill('');
    await notes.fill('alpha beta gamma');
    if (between) {
      // Its font is larger, and new text is measured.
      await last.pressSequentially('x');
      await expect(last).toBeFocused();
    }
    await page.mouse.click(box.x + 80, box.y + 20);
    await expect(notes).toBeFocused();
    // On touch the browser tells where the caret went only after the press. It was at the end.
    await expect(notes).not.toHaveInfo({ selection: [16, 16] });
    places.push((await notes.info()).selection);
  }
  expect(places[1]).toEqual(places[0]);
});

test('the first frame of a modal scope change updates a stationary editor hint', async ({ page }) => {
  const field = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  await field.hover();
  await expect.poll(() => page.evaluate(() => window.firstForm().root.tooltips.getSnapshot()?.text)).toBe('Ada');
  // The compact dialog leaves the field uncovered. Sample the first frame that
  // paints the change, before a second frame can conceal a stale hint.
  const change = (open: boolean) =>
    page.evaluate((open) => {
      const { root, controls } = window.firstForm();
      const canvas = document.querySelector('#first canvas');
      controls.scope(open);
      return new Promise<string | null>((resolve) => {
        const sample = () => {
          const painted: { role: string }[] = [];
          canvas?.dispatchEvent(new CustomEvent('ludic-controls', { detail: painted }));
          if (painted.some(({ role }) => role === 'dialog') === open)
            resolve(root.tooltips.getSnapshot()?.text ?? null);
          else requestAnimationFrame(sample);
        };
        sample();
      });
    }, open);
  expect(await change(true)).toBeNull();
  expect(await change(false)).toBe('Ada');
});

test('a disabled editor retains its ancestor hint at the current painted scale', async ({ page }) => {
  const field = control(page.locator('#first'), 'textbox', { name: 'Player name', exact: true });
  const hint = () => page.evaluate(() => window.firstForm().root.tooltips.getSnapshot());
  await field.hover();
  await expect.poll(async () => (await hint())?.text).toBe('Ada');
  const before = await hint();
  await page.evaluate(() => {
    const control = window.firstForm().controls;
    control.disable(true);
    control.transform(0.75);
  });
  await expect(field).toBeDisabled();
  await expect.poll(async () => (await hint())?.width).toBeCloseTo(present(before, 'tooltip').width * 0.75);
  expect((await hint())?.text).toBe('Ada');
});

test('Escape closes a childless dialog when the canvas owns focus', async ({ page }) => {
  const first = page.locator('#first');
  await page.evaluate(() => window.firstForm().controls.scope(true));
  const dialog = control(first, 'dialog', { name: 'Compact' });
  await expect(dialog).toBeAttached();
  await first.locator('canvas').focus();
  await expect(first.locator('canvas')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('one field cannot undo what was typed in another', async ({ page }) => {
  const first = page.locator('#first');
  const player = control(first, 'textbox', { name: 'Player name', exact: true });
  const last = control(first, 'textbox', { name: 'Last field', exact: true });
  await player.press('End');
  await player.pressSequentially('xyz');
  await expect(player).toHaveValue('Adaxyz');
  await last.press('ControlOrMeta+z');
  await expect(last).toHaveValue('Last');
  await expect(player).toHaveValue('Adaxyz');
});

test('the mouse places the caret, drags a selection and picks words and lines', async ({ page }) => {
  const notes = control(page.locator('#first'), 'textbox', { name: 'Notes', exact: true });
  await notes.fill('alpha beta gamma\ndelta');
  const box = await notes.boundingBox();
  const at = (x: number, line: number) => [box.x + 10 + x, box.y + 10 + 22.4 * (line + 0.5)] as const;
  await page.mouse.click(...at(1, 1));
  await expect(notes).toHaveInfo({ selection: [17, 17] });
  await page.mouse.click(...at(300, 0));
  await expect(notes).toHaveInfo({ selection: [16, 16] });
  await page.mouse.move(...at(1, 0));
  await page.mouse.down();
  await page.mouse.move(...at(300, 0), { steps: 3 });
  await expect(notes).toHaveInfo({ selection: [0, 16] });
  await page.mouse.move(...at(300, 1), { steps: 3 });
  await page.mouse.up();
  await page.mouse.move(...at(1, 0));
  await expect(notes).toHaveInfo({ selection: [0, 22] });
  await page.keyboard.type('one two');
  await expect(notes).toHaveValue('one two');
  await page.mouse.dblclick(...at(36, 0));
  await expect(notes).toHaveInfo({ selection: [4, 7] });
  await page.mouse.click(...at(36, 0), { clickCount: 3 });
  await expect(notes).toHaveInfo({ selection: [0, 7] });
  await page.keyboard.down('Shift');
  await page.mouse.click(...at(300, 0));
  await page.keyboard.up('Shift');
  await expect(notes).toBeFocused();
});

for (const pointerType of ['touch', 'pen'])
  test(`a tap of a ${pointerType} focuses a field and a drag scrolls past it`, async ({ page }) => {
    const notes = control(page.locator('#first'), 'textbox', { name: 'Notes', exact: true });
    const box = await notes.boundingBox();
    const canvas = page.locator('#first canvas');
    const touch = (type: string, dy = 0) =>
      canvas.dispatchEvent(type, {
        pointerType,
        pointerId: 7,
        isPrimary: true,
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        clientX: box.x + 30,
        clientY: box.y + 20 + dy,
      });
    await touch('pointerdown');
    await touch('pointermove', 30);
    await touch('pointerup', 30);
    await expect(notes).not.toBeFocused();
    await expect(page.locator('[data-ludic-editor]')).toHaveCount(0);
    await touch('pointerdown');
    await touch('pointerup');
    await expect(notes).toBeFocused();
    await expect(page.locator('#first [data-ludic-editor]')).toBeFocused();
  });

test('an empty field takes no picture until it has something to show', async ({ page }) => {
  await page.addInitScript(() => {
    const { clearRect } = CanvasRenderingContext2D.prototype;
    window.pictures = new Set();
    CanvasRenderingContext2D.prototype.clearRect = function (...box) {
      window.pictures.add(this.canvas);
      clearRect.apply(this, box);
    };
  });
  await page.reload();
  const form = page.locator('#first');
  const pictures = () => page.evaluate(() => window.pictures.size);
  await expect(control(form, 'textbox', { name: 'Last field', exact: true })).toHaveValue('Last');
  const notes = control(form, 'textbox', { name: 'Notes', exact: true });
  await expect(notes).toHaveValue('');
  // Two other fields have a text in each of the two forms.
  await expect.poll(pictures).toBe(4);
  const shot = async () => page.screenshot({ clip: await notes.boundingBox(), caret: 'initial' });
  const empty = await shot();
  await notes.fill('Written');
  await expect.poll(async () => (await shot()).equals(empty)).toBe(false);
  expect(await pictures()).toBe(5);
});

test('a field is a picture that changes only with what it shows', async ({ page }) => {
  const notes = control(page.locator('#first'), 'textbox', { name: 'Notes', exact: true });
  const shot = async () => page.screenshot({ clip: await notes.boundingBox(), caret: 'initial' });
  const empty = await shot();
  await notes.fill('Written');
  await page.evaluate(() => window.firstForm().handle.current?.focus());
  await expect(notes).not.toBeFocused();
  const written = await shot();
  expect(written.equals(empty)).toBe(false);
  await notes.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(notes).toHaveInfo({ selection: [0, 7] });
  expect((await shot()).equals(written)).toBe(false);
  await page.evaluate(() => window.firstForm().handle.current?.focus());
  await expect.poll(async () => (await shot()).equals(written)).toBe(true);
});
