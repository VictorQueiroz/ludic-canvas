import { describe, expect, it, vi } from 'vitest';
import { createAssetResolver } from '../src/assets.ts';
import { TextureStore } from '../src/gfx/textures.ts';
import { present } from '../src/present.ts';
import { fake } from './support/narrow.ts';
import { glConstants } from './support/webgl-constants.ts';

// Just the texture calls a live image makes.
function graphics() {
  let next = 1;
  const uploads: { handle: object; width: number }[] = [];
  let bound: object | null = null;
  const mock = {
    ...glConstants,
    createTexture: vi.fn(() => ({ texture: next++ })),
    deleteTexture: vi.fn(),
    bindTexture: (_target: number, handle: object | null) => {
      bound = handle;
    },
    getParameter: (key: number) => (key === glConstants.MAX_TEXTURE_SIZE ? 4096 : 0),
    pixelStorei() {},
    texParameteri() {},
    texImage2D: (...args: unknown[]) =>
      uploads.push({ handle: present(bound, 'bound'), width: (args.at(-1) as { width: number }).width }),
  };
  return { gl: fake<WebGLRenderingContext>('WebGL', mock), mock, uploads };
}
const canvas = (width: number, height: number) => ({ width, height }) as HTMLCanvasElement;

describe('live images', () => {
  it('upload synchronously on first paint, again in place only when touched, and free on delete', () => {
    const { gl, mock, uploads } = graphics();
    const store = new TextureStore(gl, createAssetResolver());
    const source = canvas(64, 32);
    store.setLive('live:1', source);
    const first = present(store.get('live:1'), 'store live:1');
    expect(first).toMatchObject({ width: 64, height: 32, bytes: 64 * 32 * 4 });
    expect(store.bytes).toBe(64 * 32 * 4);
    expect(store.get('live:1')).toBe(first);
    expect(uploads).toHaveLength(1);

    source.width = 128;
    store.touchLive('live:1');
    const second = present(store.get('live:1'), 'store live:1');
    expect(uploads).toHaveLength(2);
    expect(mock.createTexture).toHaveBeenCalledOnce();
    expect(second.handle).toBe(first.handle);
    expect(store.bytes).toBe(128 * 32 * 4);

    store.deleteLive('live:1');
    expect(mock.deleteTexture).toHaveBeenCalledWith(first.handle);
    expect(store.bytes).toBe(0);
    store.dispose();
  });
  it('advance only invalidated live-image versions before the next upload', () => {
    const { gl } = graphics();
    const store = new TextureStore(gl, createAssetResolver());
    store.setLive('a', canvas(8, 8));
    store.setLive('b', canvas(8, 8));
    store.get('a');
    store.get('b');
    const a = store.version('a'),
      b = store.version('b');
    store.invalidate(['a']);
    const next = store.version('a');
    expect(next).toBeGreaterThan(a);
    expect(store.version('b')).toBe(b);
    store.get('a');
    expect(store.version('a')).toBe(next);
    store.invalidate();
    expect(store.version('a')).toBeGreaterThan(next);
    expect(store.version('b')).toBeGreaterThan(b);
    store.dispose();
  });
  it('survive invalidation (context loss) and upload again, and stop at disposal', () => {
    const { gl, mock } = graphics();
    const store = new TextureStore(gl, createAssetResolver());
    store.setLive('live:1', canvas(8, 8));
    store.get('live:1');
    store.invalidate();
    expect(store.bytes).toBe(0);
    expect(store.get('live:1')).toMatchObject({ width: 8 });
    expect(mock.createTexture).toHaveBeenCalledTimes(2);
    store.dispose();
    expect(store.get('live:1')).toBeUndefined();
    expect(() => store.setLive('live:2', canvas(1, 1))).toThrow('destroyed');
  });
  it('report a failed upload once and keep the last good texture', () => {
    const { gl } = graphics();
    const report = vi.fn();
    const store = new TextureStore(gl, createAssetResolver(), undefined, report);
    const source = canvas(8, 8);
    store.setLive('live:1', source);
    const good = store.get('live:1');
    source.width = 0;
    store.touchLive('live:1');
    expect(store.get('live:1')).toBe(good);
    expect(store.get('live:1')).toBe(good);
    expect(report).toHaveBeenCalledOnce();
    store.dispose();
  });
});

it('retries an initial upload failure only after an explicit update', () => {
  const { gl } = graphics();
  const report = vi.fn();
  const store = new TextureStore(gl, createAssetResolver(), undefined, report);
  const source = canvas(0, 4);
  store.setLive('chart', source);
  expect(store.get('chart')).toBeUndefined();
  expect(store.get('chart')).toBeUndefined();
  expect(report).toHaveBeenCalledOnce();
  source.width = 4;
  store.touchLive('chart');
  expect(store.get('chart')).toMatchObject({ width: 4 });
  store.dispose();
});

it('never resolves a disposed live image as a URL', async () => {
  const { gl } = graphics();
  const resolve = vi.fn(() => undefined);
  const store = new TextureStore(gl, resolve);
  const id = 'ludic-live:1';
  store.setLive(id, canvas(4, 4));
  store.get(id);
  store.deleteLive(id);
  expect(store.get(id)).toBeUndefined();
  await expect(store.preload([id])).rejects.toThrow('Unknown image asset');
  expect(resolve).not.toHaveBeenCalled();
  store.get('icon');
  expect(resolve).toHaveBeenCalledWith('icon');
  store.dispose();
});

it('updates the asset version when another SVG size becomes resident', async () => {
  const { gl } = graphics();
  const cache = new TextureStore(gl, () => ({ kind: 'vector', url: 'data:image/svg+xml,%3Csvg%2F%3E' }));
  vi.stubGlobal(
    'Image',
    class {
      async decode() {}
    },
  );
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) });
  try {
    const loaded = vi.fn();
    cache.onChange = loaded;
    cache.get('vector', 64, 64);
    await vi.waitFor(() => expect(loaded).toHaveBeenCalledTimes(1));
    const version = cache.version('vector');
    cache.get('vector', 300, 300);
    await vi.waitFor(() => expect(loaded).toHaveBeenCalledTimes(2));
    expect(cache.version('vector')).toBeGreaterThan(version);
    cache.invalidate();
    expect(cache.version('vector')).toBe(0);
  } finally {
    cache.dispose();
    vi.unstubAllGlobals();
  }
});
