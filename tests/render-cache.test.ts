import { afterEach, describe, expect, it, vi } from 'vitest';
import { UiBatch } from '../src/gfx/batch.ts';
import { TextureStore } from '../src/gfx/textures.ts';
import { present } from '../src/present.ts';
import { nth, fake } from './support/narrow.ts';
import { glConstants } from './support/webgl-constants.ts';

afterEach(() => vi.unstubAllGlobals());

/** Bytes of a `bufferData` or `bufferSubData` argument; this batch never uploads a bare size. */
function bytes(data: AllowSharedBufferSource | number | null) {
  if (data === null || typeof data === 'number') throw new Error('Expected uploaded contents');
  return ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
}

function graphics() {
  const created: object[] = [];
  const buffers = new Map<object, Uint8Array>();
  const bindings = new Map<number, object>();
  const draws: number[][] = [];
  // Each program reports the attributes its own shaders declare.
  const sources = new Map<object, string>();
  const programs = new Map<object, string[]>();
  const attributes = (program: object) => present(programs.get(program), 'program attributes');
  const bound = (target: number) => present(bindings.get(target), 'bound buffer');
  const mock = {
    ...glConstants,
    createShader: () => ({}),
    shaderSource: (shader: object, source: string) => sources.set(shader, source),
    compileShader() {},
    getShaderParameter: () => true,
    deleteShader() {},
    createProgram: () => {
      const program = {};
      programs.set(program, []);
      return program;
    },
    attachShader(program: object, shader: object) {
      for (const [, names] of present(sources.get(shader), 'shader source').matchAll(/^\s*attribute \w+ ([^;]+);/gm))
        attributes(program).push(...present(names, 'attribute names').split(/,\s*/));
    },
    linkProgram() {},
    deleteProgram() {},
    getProgramParameter: (program: object, key: number) =>
      key === glConstants.LINK_STATUS ? true : key === glConstants.ACTIVE_ATTRIBUTES ? attributes(program).length : 0,
    getActiveAttrib: (program: object, index: number) => ({ name: nth(attributes(program), index), size: 1, type: 0 }),
    getAttribLocation: (program: object, name: string) => attributes(program).indexOf(name),
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    getExtension: () => null,
    getParameter: () => 0,
    createBuffer: vi.fn(() => {
      const buffer = {};
      created.push(buffer);
      return buffer;
    }),
    deleteBuffer: vi.fn((buffer: object) => buffers.delete(buffer)),
    bindBuffer: (target: number, buffer: object) => bindings.set(target, buffer),
    bufferData: vi.fn((target: number, data: AllowSharedBufferSource | number | null) =>
      buffers.set(bound(target), bytes(data).slice()),
    ),
    bufferSubData: vi.fn((target: number, offset: number, data: AllowSharedBufferSource) =>
      present(buffers.get(bound(target)), 'buffer contents').set(bytes(data), offset),
    ),
    drawElements: vi.fn(() =>
      draws.push([
        ...new Float32Array(present(buffers.get(bound(glConstants.ARRAY_BUFFER)), 'buffer contents').buffer),
      ]),
    ),
    useProgram() {},
    uniform2f() {},
    uniform1f() {},
    uniform1i() {},
    activeTexture() {},
    bindTexture() {},
    enable() {},
    disable() {},
    blendEquation() {},
    blendFunc() {},
    scissor() {},
    enableVertexAttribArray() {},
    disableVertexAttribArray() {},
    vertexAttribPointer() {},
  };
  const gl = fake<WebGLRenderingContext>('WebGL', mock);
  return { gl, mock, created, buffers, draws };
}

describe('retained UI vertices', () => {
  it.each([true, false])('reuses bindings only when a private VAO is available (%s)', (hasArrays) => {
    const { gl, mock } = graphics();
    const pointer = vi.spyOn(mock, 'vertexAttribPointer');
    const release = vi.fn();
    const divisor = vi.fn();
    const extension = vi.fn((name: string) => {
      if (name === 'OES_vertex_array_object' && hasArrays)
        return {
          VERTEX_ARRAY_BINDING_OES: 123,
          createVertexArrayOES: () => ({}),
          bindVertexArrayOES: vi.fn(),
          deleteVertexArrayOES: release,
        };
      return name === 'ANGLE_instanced_arrays' ? { vertexAttribDivisorANGLE: divisor } : null;
    });
    Object.assign(mock, { getExtension: extension });
    const batch = new UiBatch(gl);
    for (const x of [5, 5, 10]) {
      batch.begin(120, 50, 0);
      batch.rect(x, 2, 30, 40, [1, 1, 1, 1]);
      batch.end();
    }
    expect(pointer).toHaveBeenCalledTimes(hasArrays ? 6 : 18);
    expect(divisor).toHaveBeenCalledTimes(hasArrays ? 0 : 18);
    expect(extension).toHaveBeenCalledTimes(hasArrays ? 1 : 2);
    batch.dispose();
    expect(release).toHaveBeenCalledTimes(hasArrays ? 1 : 0);
  });
  it('draws unchanged batches without uploading again, updates changed ranges, and frees unused buffers', () => {
    const { gl, mock, draws } = graphics();
    const batch = new UiBatch(gl);
    const frame = (red = 0.4, second = true) => {
      batch.begin(200, 100, 0);
      batch.rect(1, 2, 30, 40, [0.1, 0.2, 0.3, 1]);
      if (second) {
        batch.setClip([0, 0, 100, 100]);
        batch.rect(50, 2, 30, 40, [red, 0.5, 0.6, 1]);
      }
      batch.end();
    };
    frame();
    const first = draws.slice();
    mock.bufferData.mockClear();
    mock.bufferSubData.mockClear();
    frame();
    expect(draws.slice(2)).toEqual(first);
    expect(mock.bufferData).not.toHaveBeenCalled();
    expect(mock.bufferSubData).not.toHaveBeenCalled();
    frame(0.8);
    expect(mock.bufferSubData).toHaveBeenCalledOnce();
    expect(bytes(nth(mock.bufferSubData.mock.calls, 0)[2]).byteLength).toBeLessThan(4 * 18 * 4);
    expect(draws[4]).toEqual(first[0]);
    expect(draws[5]).not.toEqual(first[1]);
    const deleted = mock.deleteBuffer.mock.calls.length;
    frame(0.8, false);
    expect(mock.deleteBuffer.mock.calls.length).toBe(deleted + 1);
    batch.dispose();
    batch.dispose();
    expect(mock.deleteBuffer).toHaveBeenCalledTimes(mock.createBuffer.mock.calls.length);
  });

  it('keeps main-view vertices when tile captures use another viewport', () => {
    const { gl, mock, draws } = graphics();
    const batch = new UiBatch(gl);
    const paint = (width: number, color: number, physical = width) => {
      batch.begin(width, 100, 0, physical, 100);
      batch.rect(1, 2, 30, 40, [color, 0.2, 0.3, 1]);
      batch.end();
    };
    paint(800, 0.1);
    paint(200, 0.4);
    paint(200, 0.6, 400);
    const first = draws.slice();
    mock.bufferData.mockClear();
    mock.bufferSubData.mockClear();
    paint(800, 0.1);
    paint(200, 0.4);
    paint(200, 0.6, 400);
    expect(draws.slice(3)).toEqual(first);
    expect(mock.bufferData).not.toHaveBeenCalled();
    expect(mock.bufferSubData).not.toHaveBeenCalled();
    batch.dispose();
    expect(mock.deleteBuffer).toHaveBeenCalledTimes(mock.createBuffer.mock.calls.length);
  });

  it('shares one budget across viewport sizes and retains the most recent viewport', () => {
    const { gl, mock, created, buffers } = graphics();
    const batch = new UiBatch(gl);
    const frame = (width: number) => {
      batch.begin(width, 100, 0);
      for (let i = 0; i < 2000; i++) batch.rect(i, 0, 1, 1, [1, 1, 1, 1]);
      batch.end();
    };
    const streaming = nth(created, 0);
    const indices = nth(created, 1);
    for (let width = 200; width < 212; width++) {
      frame(width);
      expect(
        [...buffers]
          .filter(([buffer]) => buffer !== streaming && buffer !== indices)
          .reduce((sum, [, data]) => sum + data.byteLength, 0),
      ).toBeLessThanOrEqual(4 * 1024 * 1024);
    }
    mock.bufferData.mockClear();
    mock.bufferSubData.mockClear();
    frame(211);
    expect(mock.bufferData).not.toHaveBeenCalled();
    expect(mock.bufferSubData).not.toHaveBeenCalled();
    expect(mock.deleteBuffer).toHaveBeenCalled();
    batch.dispose();
    expect(buffers.size).toBe(0);
  });

  it('leaves the empty middle of a large border out', () => {
    const { gl, draws } = graphics();
    const batch = new UiBatch(gl);
    /** Pixels covered by the quads of one border. */
    const covered = (width: number, height: number, radius: number) => {
      draws.length = 0;
      batch.begin(2000, 2000, 0);
      batch.ring(10, 10, width, height, [1, 1, 1, 1], radius, 1);
      batch.end();
      const vertices = nth(draws, 0);
      let area = 0;
      for (let quad = 0; quad < batch.submittedQuads; quad++) {
        const at = (vertex: number, axis: number) => nth(vertices, (quad * 4 + vertex) * 18 + axis);
        area += (at(3, 0) - at(0, 0)) * (at(3, 1) - at(0, 1));
      }
      return area;
    };
    const frame = (width: number, height: number, edge: number) =>
      (width + 2) * (height + 2) - (width - 2 * edge) * (height - 2 * edge);
    expect(covered(1000, 600, 0)).toBe(frame(1000, 600, 2));
    expect(covered(1000, 600, 20)).toBe(frame(1000, 600, 20));
    // A small control keeps its single quad.
    expect(covered(80, 30, 4)).toBe(82 * 32);
    expect(batch.submittedQuads).toBe(1);
    batch.dispose();
  });

  it('streams many small overflow batches without repeatedly scanning protected entries', () => {
    const { gl, mock } = graphics();
    let visited = 0,
      evictionIterators = 0;
    class CountedMap<K, V> extends Map<K, V> {
      override entries(): MapIterator<[K, V]> {
        evictionIterators++;
        return super.entries();
      }
      override *[Symbol.iterator](): MapIterator<[K, V]> {
        for (const entry of super[Symbol.iterator]()) {
          visited++;
          yield entry;
        }
      }
    }
    vi.stubGlobal('Map', CountedMap);
    const batch = new UiBatch(gl),
      quads = 14800;
    const frame = (width = 200) => {
      batch.begin(width, 100, 0);
      for (let i = 0; i < quads; i++) {
        batch.setClip([i % 2, 0, 100, 100]);
        batch.rect(0, 0, 1, 1, [1, 1, 1, 1]);
      }
      batch.end();
    };
    frame();
    visited = 0;
    mock.createBuffer.mockClear();
    mock.deleteBuffer.mockClear();
    frame();
    expect(batch.submittedQuads).toBe(quads);
    expect(visited).toBeLessThan(quads * 4);
    expect(mock.createBuffer).not.toHaveBeenCalled();
    expect(mock.deleteBuffer).not.toHaveBeenCalled();
    evictionIterators = 0;
    frame(201);
    expect(batch.submittedQuads).toBe(quads);
    expect(evictionIterators).toBeLessThan(32);
    batch.dispose();
  });

  it('keeps retained allocations bounded while oversized frames still render every quad', () => {
    const { gl, mock, created, buffers } = graphics();
    const batch = new UiBatch(gl);
    const streaming = nth(created, 0);
    const indices = nth(created, 1);
    for (let frame = 0; frame < 2; frame++) {
      mock.bufferData.mockClear();
      mock.bufferSubData.mockClear();
      mock.createBuffer.mockClear();
      mock.deleteBuffer.mockClear();
      batch.begin(200, 100, frame);
      for (let i = 0; i < 18000; i++) batch.rect(i, 0, 1, 1, [1, 1, 1, 1]);
      batch.end();
      expect(batch.submittedQuads).toBe(18000);
      if (frame === 1) {
        expect(mock.createBuffer).not.toHaveBeenCalled();
        expect(mock.deleteBuffer).not.toHaveBeenCalled();
        expect(mock.bufferData).toHaveBeenCalledOnce();
        expect(bytes(nth(mock.bufferData.mock.calls, 0)[1]).byteLength).toBe(8192 * 4 * 18 * 4);
        expect(mock.bufferSubData).not.toHaveBeenCalled();
      }
      expect(
        [...buffers]
          .filter(([buffer]) => buffer !== streaming && buffer !== indices)
          .reduce((n, [, data]) => n + data.byteLength, 0),
      ).toBeLessThanOrEqual(4 * 1024 * 1024);
    }
    batch.dispose();
    expect(buffers.size).toBe(0);
  });
});

it('caches vector limits across lookups and refreshes them after full/context invalidation', () => {
  const getParameter = vi.fn(() => 1024);
  vi.stubGlobal(
    'fetch',
    (_url: unknown, { signal }: RequestInit) =>
      new Promise((_resolve, reject) => {
        const aborted = present(signal, 'signal');
        aborted.addEventListener('abort', () => reject(aborted.reason));
      }),
  );
  const cache = new TextureStore(fake<WebGLRenderingContext>('WebGL', { ...glConstants, getParameter }), () => ({
    url: '/icon.svg',
    kind: 'vector',
  }));
  for (let i = 0; i < 10; i++) cache.get('icon', 100, 100);
  expect(getParameter).toHaveBeenCalledOnce();
  cache.invalidate(['icon']);
  cache.get('icon', 100, 100);
  expect(getParameter).toHaveBeenCalledOnce();
  cache.invalidate();
  getParameter.mockReturnValue(512);
  cache.get('icon', 100, 100);
  expect(getParameter).toHaveBeenCalledTimes(2);
  cache.dispose();
});

describe('rectangle instance uploads', () => {
  function columns(count: number) {
    return {
      count,
      x: Float32Array.from({ length: count }, (_, i) => i),
      y: new Float32Array(count),
      width: new Float32Array(count).fill(1),
      height: new Float32Array(count).fill(2),
      colorIndex: new Uint8Array(count),
      colors: [[1, 0, 0, 1]] as const,
      originX: 0,
      originY: 0,
      scale: 1,
      radius: 0,
      right: count,
      bottom: 20,
    };
  }

  function capable() {
    const { gl, mock } = graphics();
    const draw = vi.fn<(mode: number, first: number, count: number, instances: number) => void>();
    const release = vi.fn();
    Object.assign(mock, {
      getExtension: (name: string) =>
        name === 'ANGLE_instanced_arrays'
          ? { drawArraysInstancedANGLE: draw, vertexAttribDivisorANGLE() {} }
          : {
              VERTEX_ARRAY_BINDING_OES: 123,
              createVertexArrayOES: () => ({}),
              bindVertexArrayOES() {},
              deleteVertexArrayOES: release,
            },
    });
    const batch = new UiBatch(gl);
    return { batch, mock, draw, release };
  }

  it('keeps small runs indexed and falls back once if the optional shader fails', () => {
    const { batch, mock, draw } = capable();
    const shader = vi.fn(() => false);
    Object.assign(mock, { getShaderParameter: shader, getShaderInfoLog: () => 'Unsupported' });
    batch.begin(1024, 20, 0);
    batch.rects(columns(4));
    expect(shader).not.toHaveBeenCalled();
    batch.rects(columns(512));
    batch.rects(columns(512));
    batch.end();
    expect(shader).toHaveBeenCalledTimes(1);
    expect(draw).not.toHaveBeenCalled();
    expect(batch.submittedQuads).toBe(1028);
    expect(batch.drawCalls).toBe(1);
    batch.dispose();
  });

  it('uploads one compact record per visible rectangle, reuses unchanged data and releases all resources', () => {
    const { batch, mock, draw, release } = capable();
    const run = columns(8300);
    run.width[0] = 0;
    run.colorIndex[1] = 3;
    run.y[2] = NaN;
    const paint = () => {
      batch.begin(run.count, 20, 0);
      batch.rects(run);
      batch.end();
    };
    mock.bufferData.mockClear();
    paint();
    expect(draw.mock.calls.map((args) => args[3])).toEqual([8192, 105]);
    expect(batch.submittedQuads).toBe(8297);
    expect(batch.drawCalls).toBe(2);
    const uploaded = mock.bufferData.mock.calls.reduce((total, [, data]) => total + bytes(data).byteLength, 0);
    expect(uploaded).toBeLessThan(8297 * 48);
    mock.bufferData.mockClear();
    paint();
    expect(mock.bufferData).not.toHaveBeenCalled();
    expect(mock.bufferSubData).not.toHaveBeenCalled();
    run.y[7] = 1;
    paint();
    expect(mock.bufferSubData).toHaveBeenCalledTimes(1);
    expect(bytes(nth(mock.bufferSubData.mock.calls, 0)[2]).byteLength).toBeLessThan(48);
    batch.dispose();
    expect(mock.deleteBuffer).toHaveBeenCalledTimes(mock.createBuffer.mock.calls.length);
    expect(release).toHaveBeenCalledTimes(2);
  });
  it('keeps ordinary indexed batches together when extensions are unavailable', () => {
    const { gl, mock } = graphics();
    const batch = new UiBatch(gl);
    batch.begin(1024, 20, 0);
    batch.rect(0, 0, 12, 12, [1, 1, 1, 1]);
    batch.rects(columns(1024));
    batch.end();
    expect(batch.drawCalls).toBe(1);
    expect(batch.submittedQuads).toBe(1025);
    expect(mock.drawElements).toHaveBeenCalledTimes(1);
    batch.dispose();
  });
});
