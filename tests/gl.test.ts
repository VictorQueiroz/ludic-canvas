import { describe, expect, it, vi } from 'vitest';
import { createFramebuffer, createProgram, createTexture, deleteFramebuffer } from '../src/gfx/gl.ts';
import { acquireWebGL } from '../src/gfx/webgl.ts';
import { fake } from './support/narrow.ts';
import { glConstants } from './support/webgl-constants.ts';

describe('WebGL selection', () => {
  it('reserves fallback for auto and leaves an explicitly supplied context in place', () => {
    const requested = vi.fn();
    function getContext(name: 'webgl'): WebGLRenderingContext;
    function getContext(name: string): null;
    function getContext(name: string) {
      requested(name);
      return name === 'webgl' ? gl : null;
    }
    const canvas = fake<HTMLCanvasElement>('canvas', { getContext });
    const gl: WebGLRenderingContext = fake<WebGLRenderingContext>('WebGL', { canvas });
    expect(acquireWebGL(canvas, 'auto')).toBe(gl);
    expect(requested).toHaveBeenCalledTimes(2);
    expect(() => acquireWebGL(canvas, 'webgl2')).toThrow('WebGL 2 is unavailable');
    expect(() => acquireWebGL(canvas, 'webgl2', gl)).toThrow('match');
    expect(acquireWebGL(canvas, 'auto', gl)).toBe(gl);
    expect(requested).toHaveBeenCalledTimes(3);
  });
});

function context() {
  const state = new Map<number, unknown>([
    [glConstants.TEXTURE_BINDING_2D, { engine: true }],
    [glConstants.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true],
    [glConstants.UNPACK_COLORSPACE_CONVERSION_WEBGL, 99],
    [glConstants.UNPACK_FLIP_Y_WEBGL, true],
    [glConstants.UNPACK_ALIGNMENT, 1],
    [glConstants.MAX_TEXTURE_SIZE, 4096],
  ]);
  const gl = {
    ...glConstants,
    getParameter: (key: number) => state.get(key),
    createTexture: vi.fn(() => ({})),
    deleteTexture: vi.fn(),
    bindTexture: vi.fn((_target: number, value: unknown) => state.set(glConstants.TEXTURE_BINDING_2D, value)),
    pixelStorei: vi.fn((key: number, value: unknown) => state.set(key, value)),
    texImage2D: vi.fn(),
    texParameteri: vi.fn(),
  };
  return { gl: fake<WebGLRenderingContext>('WebGL', gl), mock: gl, state };
}
describe('shared-context allocations', () => {
  it.each(['success', 'allocation', 'attachment'])('balances framebuffer resources on %s', (phase) => {
    const { mock } = context();
    const allocate = vi.fn(() => (phase === 'allocation' ? null : {}));
    const release = vi.fn();
    const gl = fake<WebGLRenderingContext>('WebGL', {
      ...mock,
      deleteFramebuffer: release,
      bindFramebuffer() {},
      framebufferTexture2D() {
        if (phase === 'attachment') throw new Error('attachment failed');
      },
    });
    // A lost context can return null despite the DOM declaration.
    Object.assign(gl, { createFramebuffer: allocate });
    const create = () => createFramebuffer(gl, 2, 2);
    if (phase === 'success') deleteFramebuffer(gl, create());
    else expect(create).toThrow(phase === 'allocation' ? 'Missing framebuffer' : 'attachment failed');
    expect(mock.createTexture).toHaveBeenCalledOnce();
    expect(mock.deleteTexture).toHaveBeenCalledExactlyOnceWith(mock.createTexture.mock.results[0]?.value);
    expect(allocate).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledTimes(phase === 'allocation' ? 0 : 1);
  });
  it('restores texture bindings and every pixel-store parameter after success and failure', () => {
    const { gl, mock, state } = context(),
      before = new Map(state);
    const texture = createTexture(gl, { width: 2, height: 3, data: null });
    expect(texture.bytes).toBe(24);
    expect(state).toEqual(before);
    mock.texImage2D.mockImplementationOnce(() => {
      throw new Error('upload failed');
    });
    expect(() => createTexture(gl, { width: 2, height: 2, data: null })).toThrow('upload failed');
    expect(mock.deleteTexture).toHaveBeenCalledOnce();
    expect(state).toEqual(before);
  });
  it('rejects dimensions before allocation', () => {
    const { gl, mock } = context();
    expect(() => createTexture(gl, { width: 4097, height: 1, data: null })).toThrow('supported limit');
    expect(() => createTexture(gl, { width: NaN, height: 1, data: null })).toThrow('supported limit');
    expect(mock.createTexture).not.toHaveBeenCalled();
  });
  it('releases shaders and the program after a link failure', () => {
    const gl = {
      ...glConstants,
      createShader: () => ({}),
      shaderSource() {},
      compileShader() {},
      getShaderParameter: () => true,
      deleteShader: vi.fn(),
      createProgram: () => ({}),
      attachShader() {},
      linkProgram() {},
      getProgramParameter: () => false,
      getProgramInfoLog: () => 'link error',
      deleteProgram: vi.fn(),
    };
    expect(() => createProgram(fake<WebGLRenderingContext>('WebGL', gl), 'vertex', 'fragment')).toThrow('link error');
    expect(gl.deleteShader).toHaveBeenCalledTimes(2);
    expect(gl.deleteProgram).toHaveBeenCalledOnce();
  });
});
