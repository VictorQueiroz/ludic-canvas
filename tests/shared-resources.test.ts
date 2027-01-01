import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { BatchResources, UiBatch } from '../src/gfx/batch.ts';
import { fontSources } from '../src/gfx/font-loading.ts';
import { resourceLimits } from '../src/resources.ts';
import { compile } from '../src/wasm/host.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { fake } from './support/narrow.ts';
import { glConstants } from './support/webgl-constants.ts';

function graphics() {
  const mock = {
    ...glConstants,
    createShader: () => ({}),
    shaderSource() {},
    compileShader() {},
    getShaderParameter: () => true,
    deleteShader() {},
    createProgram: vi.fn(() => ({})),
    attachShader() {},
    linkProgram() {},
    deleteProgram: vi.fn(),
    getProgramParameter: (_program: object, key: number) => (key === glConstants.LINK_STATUS ? true : 0),
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    getExtension: () => null,
    getParameter: () => 0,
    createBuffer: vi.fn(() => ({})),
    deleteBuffer: vi.fn((_buffer: object) => {}),
    bindBuffer() {},
    bufferData() {},
  };
  return { mock, gl: fake<WebGLRenderingContext>('WebGL', mock) };
}

describe('resources shared between batches', () => {
  it('compiles one program, and no batch deletes what it does not own', () => {
    const { gl, mock } = graphics();
    const shared = new BatchResources(gl);
    const deleted = () => mock.deleteBuffer.mock.calls.map(([buffer]) => buffer);
    const [first, second] = [new UiBatch(gl, true, shared), new UiBatch(gl, true, shared)];
    expect(mock.createProgram).toHaveBeenCalledOnce();
    first.dispose();
    second.dispose();
    expect(mock.deleteProgram).not.toHaveBeenCalled();
    expect(deleted()).not.toContain(shared.indices);
    shared.dispose();
    shared.dispose();
    expect(mock.deleteProgram).toHaveBeenCalledOnce();
    expect(deleted()).toContain(shared.indices);
  });

  it('a batch of its own deletes everything it made', () => {
    const { gl, mock } = graphics();
    new UiBatch(gl).dispose();
    expect(mock.deleteProgram).toHaveBeenCalledOnce();
    expect(mock.deleteBuffer).toHaveBeenCalledTimes(mock.createBuffer.mock.calls.length);
  });
});

it('layouts of one compiled module keep their own nodes and pixel grid', async () => {
  const module = await compile(readFileSync('assets/layout.wasm'));
  const [fine, coarse] = [await YogaLayout.load(module), await YogaLayout.load(module)];
  const measure = (layout: YogaLayout) => {
    const node = layout.create();
    layout.calculate(node, 10.3, 10.3);
    const box = new Float32Array(4);
    layout.readLayouts(Uint32Array.of(node), box);
    return box[2];
  };
  fine.setPointScale(10);
  coarse.setPointScale(1);
  expect(measure(fine)).toBeCloseTo(10.3);
  expect(measure(coarse)).toBe(10);
  coarse.dispose();
  expect(measure(fine)).toBeCloseTo(10.3);
});

it('checks fonts and limits before anything is loaded', () => {
  expect(fontSources(undefined)).toHaveLength(1);
  expect(() => fontSources([])).toThrow('between one and four');
  const font = { name: 'a', atlas: '', metrics: '' };
  expect(() => fontSources([font, font])).toThrow('unique');
  expect(resourceLimits({ maxBytes: 5 })).toMatchObject({ maxBytes: 5, maxTextureSize: 8192 });
  expect(() => resourceLimits({ maxBytes: 0 })).toThrow('resourceLimits.maxBytes must be a positive');
  expect(() => resourceLimits({ maxBytes: 1.5 })).toThrow('must be an integer');
});
