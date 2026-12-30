import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeyboardInset } from '../src/browser/keyboard.ts';

afterEach(() => vi.unstubAllGlobals());

function viewport(height: number, offsetTop = 0) {
  const target = new EventTarget();
  return Object.assign(target, { height, offsetTop, width: 390 });
}

describe('the on-screen keyboard inset', () => {
  it('measures the canvas hidden below the visual viewport, and notifies only on change', () => {
    const vv = viewport(844);
    vi.stubGlobal('window', Object.assign(new EventTarget(), { visualViewport: vv }));
    const canvas = { getBoundingClientRect: () => ({ top: 0, bottom: 844, height: 844 }) } as HTMLCanvasElement;
    const keyboard = new KeyboardInset(canvas);
    const changes = vi.fn();
    keyboard.subscribe(changes);
    keyboard.update();
    expect(keyboard.get()).toBe(0);
    expect(changes).not.toHaveBeenCalled();
    // The keyboard rises: the visual viewport shrinks to 508 px.
    vv.height = 508;
    vv.dispatchEvent(new Event('resize'));
    expect(keyboard.get()).toBe(336);
    expect(changes).toHaveBeenCalledTimes(1);
    // iOS pans the visual viewport to keep the field visible: the covered part shrinks with the pan.
    vv.offsetTop = 120;
    vv.dispatchEvent(new Event('scroll'));
    expect(keyboard.get()).toBe(216);
    // Browser toolbars moving (small differences) are not a keyboard.
    vv.height = 790;
    vv.offsetTop = 0;
    vv.dispatchEvent(new Event('resize'));
    expect(keyboard.get()).toBe(0);
    keyboard.destroy();
  });

  it('stays 0 without a visual viewport (desktops) or when the page resizes its layout', () => {
    vi.stubGlobal('window', Object.assign(new EventTarget(), {}));
    const canvas = { getBoundingClientRect: () => ({ top: 0, bottom: 500, height: 500 }) } as HTMLCanvasElement;
    const keyboard = new KeyboardInset(canvas);
    keyboard.update();
    expect(keyboard.get()).toBe(0);
  });
});

it('measures an already open keyboard, ignores zoom, and stops on teardown', () => {
  const vv = Object.assign(viewport(500), { scale: 1 });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { visualViewport: vv, innerHeight: 844 }));
  const canvas = { getBoundingClientRect: () => ({ bottom: 700, height: 180 }) } as HTMLCanvasElement;
  const keyboard = new KeyboardInset(canvas);
  expect(keyboard.get()).toBe(180);
  vv.scale = 2;
  vv.dispatchEvent(new Event('resize'));
  expect(keyboard.get()).toBe(0);
  keyboard.destroy();
  vv.scale = 1;
  vv.dispatchEvent(new Event('resize'));
  expect(keyboard.get()).toBe(0);
});

it('does not count a canvas below the page fold as a keyboard', () => {
  const vv = viewport(800);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { visualViewport: vv, innerHeight: 800 }));
  const canvas = { getBoundingClientRect: () => ({ bottom: 1200, height: 500 }) } as HTMLCanvasElement;
  const keyboard = new KeyboardInset(canvas);
  keyboard.update();
  expect(keyboard.get()).toBe(0);
  keyboard.destroy();
});

it('uses the actual viewport edge on a partially visible canvas and refreshes on a frame', () => {
  const vv = viewport(500);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { visualViewport: vv, innerHeight: 800 }));
  const canvas = { getBoundingClientRect: () => ({ bottom: 1200, height: 1200 }) } as HTMLCanvasElement;
  const keyboard = new KeyboardInset(canvas);
  const notify = vi.fn();
  keyboard.subscribe(notify);
  expect(keyboard.get()).toBe(300);
  expect(keyboard.top()).toBe(500);
  keyboard.update({ bottom: 1100, height: 1000 });
  expect(keyboard.top()).toBe(400);
  keyboard.update({ bottom: 450, height: 450 });
  expect(keyboard.top()).toBeUndefined();
  expect(keyboard.get()).toBe(0);
  expect(notify).toHaveBeenCalledTimes(2);
  keyboard.destroy();
});

it('detects a large keyboard even when only the canvas edge is covered', () => {
  const vv = viewport(500);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { visualViewport: vv, innerHeight: 800 }));
  const canvas = { getBoundingClientRect: () => ({ bottom: 550, height: 550 }) } as HTMLCanvasElement;
  const keyboard = new KeyboardInset(canvas);
  expect(keyboard.get()).toBe(50);
  expect(keyboard.top()).toBe(500);
  keyboard.update({ bottom: 300, height: 300 });
  expect(keyboard.get()).toBe(0);
  keyboard.destroy();
});
