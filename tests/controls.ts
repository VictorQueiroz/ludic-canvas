// Finds what Ludic Canvas painted. The canvas has no elements for Playwright to look up, so it is asked.
import { expect as base, test, type FrameLocator, type Locator, type Page } from '@playwright/test';
import type { ControlInfo } from '../src/runtime/input.ts';

export { test };
export type { Page, Locator };

type Info = Omit<ControlInfo, 'focus'>;
type Name = string | RegExp;
interface Query {
  name?: Name;
  exact?: boolean;
  level?: number;
  selected?: boolean;
}
type Scope = Page | Locator | FrameLocator;
type Position = { x: number; y: number };

/**
 * Runs in the page. Positions become relative to the viewport of its frame. Focuses a control that was found before,
 * unless another one has taken its place in the list since.
 */
function ask(within: Element, focus: { info: Info; index: number } | undefined) {
  const found: Info[] = [];
  let focused = false;
  const canvases = within instanceof HTMLCanvasElement ? [within] : within.querySelectorAll('canvas');
  for (const canvas of canvases) {
    const list: ControlInfo[] = [];
    canvas.dispatchEvent(new CustomEvent('ludic-controls', { detail: list }));
    const { x, y } = canvas.getBoundingClientRect();
    for (const { focus: take, ...info } of list) {
      if (focus?.index === found.length && focus.info.role === info.role && focus.info.label === info.label) {
        take();
        focused = true;
      }
      found.push({ ...info, x: info.x + x, y: info.y + y });
    }
  }
  const { x, y } = within.getBoundingClientRect();
  return { found, focused, origin: { x, y } };
}

export class Control {
  readonly #within: Locator;
  readonly #role: string;
  readonly #query: Query;
  readonly #index: number | undefined;
  constructor(within: Locator, role: string, query: Query, index?: number) {
    this.#within = within;
    this.#role = role;
    this.#query = query;
    this.#index = index;
  }
  get #page() {
    return this.#within.page();
  }
  toString() {
    return `${this.#role} ${String(this.#query.name ?? '')}`;
  }
  #matches(info: Info) {
    const { name, exact, level, selected } = this.#query;
    if (info.role !== this.#role || info.hidden) return false;
    if ((level ?? info.level) !== info.level || (selected ?? info.selected) !== info.selected) return false;
    if (name === undefined) return true;
    if (name instanceof RegExp) return name.test(info.label);
    return exact ? info.label === name : info.label.toLowerCase().includes(name.toLowerCase());
  }
  /** Asks the page, and once more for each time that its frame is replaced meanwhile. */
  async #ask(focus?: { info: Info; index: number }) {
    for (let left = 5; ; left--)
      try {
        return await this.#within.evaluate(ask, focus);
      } catch (error) {
        const replaced = error instanceof Error && /Frame was detached|context was destroyed/.test(error.message);
        if (!replaced || !left) throw error;
      }
  }
  async #indexed() {
    const { found: all } = await this.#ask();
    const found = all.map((info, index) => ({ info, index })).filter(({ info }) => this.#matches(info));
    return this.#index === undefined ? found : found.slice(this.#index, this.#index + 1);
  }
  async all() {
    return (await this.#indexed()).map(({ info }) => info);
  }
  async count() {
    return (await this.#indexed()).length;
  }
  nth(index: number) {
    return new Control(this.#within, this.#role, this.#query, index);
  }
  first() {
    return this.nth(0);
  }
  /** Waits for the one control this describes, in the same place for two frames. */
  async info(ready: (info: Info) => boolean = () => true): Promise<Info> {
    return (await this.#find(ready)).info;
  }
  async #find(ready: (info: Info) => boolean = () => true) {
    let found: { info: Info; index: number } | undefined;
    await base(async () => {
      const [one, ...more] = await this.#indexed();
      if (!one || more.length || !ready(one.info)) {
        found = undefined;
        throw new Error(`${one ? `${more.length + 1} found` : 'none found'}: ${this.toString()}`);
      }
      found = one;
    }).toPass({ intervals: [20, 50, 100], timeout: 5_000 });
    if (!found) throw new Error(`Not found: ${this.toString()}`);
    return found;
  }
  /** From the page's corner, also for a control in a frame. */
  async #offset() {
    const { origin } = await this.#ask();
    const box = await this.#within.boundingBox();
    return { x: (box?.x ?? origin.x) - origin.x, y: (box?.y ?? origin.y) - origin.y };
  }
  async boundingBox() {
    const { x, y, width, height } = await this.info();
    const offset = await this.#offset();
    // A browser measures its elements in 64ths of a pixel.
    const round = (value: number) => Math.round(value * 64) / 64;
    return { x: round(x + offset.x), y: round(y + offset.y), width: round(width), height: round(height) };
  }
  /** Waits until the control takes input and has stopped moving, and brings its canvas into view. */
  async #point(position?: Position) {
    await this.#within.scrollIntoViewIfNeeded();
    let last = '';
    await this.info((info) => {
      const box = `${info.x} ${info.y} ${info.width} ${info.height}`;
      const still = box === last;
      last = box;
      return still && !info.disabled;
    });
    const { x, y, width, height } = await this.boundingBox();
    return [x + (position?.x ?? width / 2), y + (position?.y ?? height / 2)] as const;
  }
  async click({
    position,
    modifiers = [],
    button,
  }: { position?: Position; modifiers?: readonly string[]; button?: 'middle' | 'right' } = {}) {
    const point = await this.#point(position);
    for (const key of modifiers) await this.#page.keyboard.down(key);
    await this.#page.mouse.click(...point, { button });
    for (const key of modifiers) await this.#page.keyboard.up(key);
  }
  async hover({ position }: { position?: Position } = {}) {
    await this.#page.mouse.move(...(await this.#point(position)));
  }
  async tap() {
    await this.#page.touchscreen.tap(...(await this.#point()));
  }
  async focus() {
    await base(async () => {
      const { focused } = await this.#ask(await this.#find());
      if (!focused) throw new Error(`Moved in the list: ${this.toString()}`);
    }).toPass({ intervals: [20, 50, 100], timeout: 5_000 });
  }
  async press(key: string) {
    await this.focus();
    await this.#page.keyboard.press(key);
  }
  /** The invisible element that receives typing for a text field, once the field has the focus. */
  async typing() {
    await this.focus();
    return this.#within.locator('[data-ludic-editor]:focus');
  }
  async fill(value: string) {
    await (await this.typing()).fill(value);
  }
  async pressSequentially(text: string) {
    await this.focus();
    await this.#page.keyboard.type(text);
  }
}

class ControlAssertions {
  readonly #control: Control;
  readonly #wanted: boolean;
  constructor(control: Control, wanted = true) {
    this.#control = control;
    this.#wanted = wanted;
  }
  get not() {
    return new ControlAssertions(this.#control, !this.#wanted);
  }
  async #every(what: string, holds: (info: Info) => boolean, timeout?: number) {
    await base
      .poll(
        async () => {
          // A frame that is being replaced cannot answer, and the new one will.
          const all = await this.#control.all().catch((error: unknown) => {
            if (/detached|context was destroyed/.test(String(error))) return undefined;
            throw error;
          });
          if (!all) return !this.#wanted;
          return all.length > 0 && all.every(holds);
        },
        { message: `${this.#control.toString()} ${this.#wanted ? 'is' : 'is not'} ${what}`, timeout },
      )
      .toBe(this.#wanted);
  }
  toBeAttached(options?: { timeout?: number }) {
    return this.#every('painted', () => true, options?.timeout);
  }
  toBeVisible(options?: { timeout?: number }) {
    return this.#every('visible', ({ width, height }) => width > 0 && height > 0, options?.timeout);
  }
  toBeHidden() {
    return this.not.toBeVisible();
  }
  toBeFocused() {
    return this.#every('focused', ({ focused }) => focused);
  }
  toBeEnabled(options?: { timeout?: number }) {
    return this.#every('enabled', ({ disabled }) => !disabled, options?.timeout);
  }
  toBeDisabled() {
    return this.#every('disabled', ({ disabled }) => disabled);
  }
  async toHaveCount(count: number) {
    const found = base.poll(() => this.#control.count(), { message: this.#control.toString() });
    await (this.#wanted ? found.toBe(count) : found.not.toBe(count));
  }
  toHaveValue(value: string) {
    return this.toHaveInfo({ value });
  }
  /** Compares part of what is known about the control. */
  async toHaveInfo(info: Partial<Info>) {
    const found = base.poll(async () => (await this.#control.all())[0], { message: this.#control.toString() });
    await (this.#wanted ? found.toMatchObject(info) : found.not.toMatchObject(info));
  }
}

interface ControlExpect {
  (control: Control): ControlAssertions;
}
/** Playwright's `expect`, which also takes a control. */
export const expect: ControlExpect & typeof base = new Proxy(base, {
  apply(target, self, args: unknown[]): unknown {
    return args[0] instanceof Control ? new ControlAssertions(args[0]) : Reflect.apply(target, self, args);
  },
}) as ControlExpect & typeof base;

/** A painted control by its role and label, on the canvases of a page, a frame or an element. */
export function control(scope: Scope, role: string, query: Query = {}) {
  const whole = 'goto' in scope || 'owner' in scope;
  return new Control(whole ? scope.locator('body') : scope, role, query);
}
