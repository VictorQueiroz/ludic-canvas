import { readFile } from 'node:fs/promises';
import { createRef } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { validateFontMetrics, View, type NodeHandle } from '../src/core.ts';
import { createNativeUI } from '../src/platform/native.ts';

afterEach(() => vi.unstubAllGlobals());
function install(textVersion?: number) {
  let next = 0;
  let listen: ((raw: Record<string, unknown>) => boolean) | null = null;
  const bridge = {
    version: 1,
    textVersion,
    shapeText: vi.fn(),
    textCarets: vi.fn(),
    textRange: vi.fn(),
    releaseText: vi.fn(),
    createSurface: vi.fn(() => 7),
    destroySurface: vi.fn(),
    createLayout: () => 1,
    layout: (_ctx: number, op: number) => (op === 1 ? ++next : 0),
    readLayouts: (_ctx: number, ids: Uint32Array, out: Float32Array) => {
      ids.forEach((_id, i) => out.set([0, 0, 100, 30], i * 4));
    },
    listen: (_surface: number, fn: typeof listen) => {
      listen = fn;
    },
    focus: (_surface: number, key: number) => {
      listen?.({ type: 'focus', key });
      return true;
    },
    size: () => ({ width: 100, height: 30, scale: 2 }),
    submit: vi.fn(),
    semantics: vi.fn(),
    textCaret: vi.fn(),
  };
  vi.stubGlobal('__ludicNative', bridge);
  return bridge;
}

test.each([undefined, 0, 2])('rejects unsupported native text version %s before allocating a surface', (version) => {
  const bridge = install(version);
  expect(() => createNativeUI({ nativeText: true, autoStart: false })).toThrow(/Native text unavailable/);
  expect(bridge.createSurface).not.toHaveBeenCalled();
});

test('forwards focused caret changes in logical surface coordinates and clears the caret on disposal', async () => {
  const bridge = install(1);
  const ui = createNativeUI({ nativeText: true, autoStart: false });
  const target = createRef<NodeHandle>();
  let y = 2;
  ui.render(
    <View
      ref={target}
      id="editor"
      label="Field"
      focusable
      textCaret={() => ({ x: 3, y, height: 14 })}
      style={{ translateX: 10 }}
    />,
  );
  await vi.waitFor(() => expect(target.current).not.toBeNull(), { interval: 2 });
  ui.frame();
  expect(ui.focus('editor')).toBe(true);
  ui.frame();
  expect(bridge.textCaret.mock.calls).toEqual([[7, 13, 2, 1, 14]]);
  y = 5;
  ui.frame();
  expect(bridge.textCaret.mock.calls.at(-1)).toEqual([7, 13, 5, 1, 14]);
  ui.destroy();
  expect(bridge.textCaret.mock.calls.at(-1)).toEqual([7]);
  expect(bridge.destroySurface).toHaveBeenCalledWith(7);
});

test('requires all shaping hooks for textVersion 1 but not a caret placement hook', () => {
  const bridge = install(1);
  Object.assign(bridge, { textRange: undefined });
  expect(() => createNativeUI({ nativeText: true, autoStart: false })).toThrow(/Native text unavailable/);
  expect(bridge.createSurface).not.toHaveBeenCalled();
  Object.assign(bridge, { textRange: vi.fn(), textCaret: undefined });
  const ui = createNativeUI({ nativeText: true, autoStart: false });
  ui.destroy();
  expect(bridge.destroySurface).toHaveBeenCalledWith(7);
});

test('an atlas host need not implement shaping or advertise any text version', async () => {
  const bridge = install();
  const metrics = await readFile(new URL('../assets/default-font.json', import.meta.url), 'utf8');
  const { atlas } = validateFontMetrics(JSON.parse(metrics));
  Object.assign(bridge, {
    shapeText: undefined,
    readAsset: () => metrics,
    loadImage: () => ({ handle: 1, width: atlas.width, height: atlas.height, bytes: 0 }),
  });
  const ui = createNativeUI({ autoStart: false });
  ui.destroy();
  expect(bridge.destroySurface).toHaveBeenCalledWith(7);
});
