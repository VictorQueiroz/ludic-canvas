import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import type { LayerAnimation } from '../src/platform/contracts.ts';
import type { AnimationSpec } from '../src/motion/spec.ts';
import { sample } from '../src/motion/sample.ts';
import { RecordingRenderer } from '../src/platform/commands.ts';
import type { Commit, Result } from '../src/browser/compositor/messages.ts';
import { openCompositor } from '../src/browser/compositor/module.ts';
import { decode, encode } from '../src/browser/compositor/wire.ts';
import { fake, nth } from './support/narrow.ts';
import { glConstants } from './support/webgl-constants.ts';

const module = new WebAssembly.Module(
  readFileSync(process.env.COMPOSITOR_WASM ?? new URL('../assets/compositor.wasm', import.meta.url)),
);

/** Accepts every call. tools/compositor/compare.ts checks the pixels in real browsers. */
function context() {
  const nothing = () => {};
  const create = () => ({});
  const lost = vi.fn(() => false);
  const canvas = { width: 0, height: 0 };
  const calls = [
    ...['shaderSource', 'compileShader', 'deleteShader', 'attachShader', 'bindAttribLocation', 'linkProgram'],
    ...['useProgram', 'deleteProgram', 'uniform1i', 'uniform1f', 'uniform2f', 'bindBuffer', 'bufferData'],
    ...['deleteBuffer', 'enableVertexAttribArray', 'vertexAttribPointer', 'activeTexture', 'bindTexture'],
    ...['texImage2D', 'texParameteri', 'deleteTexture', 'bindFramebuffer', 'framebufferTexture2D'],
    ...['deleteFramebuffer', 'viewport', 'scissor', 'enable', 'disable', 'blendFunc', 'clearColor', 'clear'],
  ];
  const drawElements = vi.fn();
  const gl = fake<WebGL2RenderingContext>('WebGL', {
    ...glConstants,
    ...Object.fromEntries(calls.map((name) => [name, nothing])),
    ...{ createShader: create, createProgram: create, createBuffer: create, createTexture: create },
    ...{ createFramebuffer: create, getUniformLocation: create, drawElements, isContextLost: lost },
    canvas: fake<HTMLCanvasElement>('canvas', canvas),
    getProgramParameter: () => true,
    getParameter: () => 4096,
    checkFramebufferStatus: () => 0x8cd5,
  });
  return { gl, lost, canvas, drawElements };
}

function commit(sequence: number, more: Partial<Commit> = {}, picture = false): Commit {
  const renderer = new RecordingRenderer({ version: 2 });
  renderer.begin(200, 100, 0);
  renderer.openLayer?.(7, {
    ...{ x: 0, y: 0, w: 50, h: 50, anchorX: 0, anchorY: 0, opacity: 1, translateX: 0, translateY: 0 },
    ...{ scaleX: 1, scaleY: 1, rotation: 0, cornerRadius: 0, clip: false },
  });
  renderer.rect(0, 0, 10, 10, [1, 1, 1, 1]);
  if (picture) renderer.image({ handle: {}, width: 1, height: 1, bytes: 4 }, 0, 0, 10, 10, [0, 0, 1, 1], [1, 1, 1, 1]);
  renderer.closeLayer?.();
  renderer.end();
  return {
    ...{ type: 'commit', sequence, base: 0, time: 0, width: 200, height: 100 },
    ...{ physicalWidth: 200, physicalHeight: 100, images: [], animations: [], scrolls: [] },
    commands: renderer.frame.commands.slice(),
    ...more,
  };
}
const moved = (results: readonly Result[]) => results.filter((result) => result.type === 'moved');

it('draws, reports and frees through the packaged module', async () => {
  const { gl, canvas, drawElements } = context();
  const presented = vi.fn();
  const compositor = await openCompositor(module, gl, presented);
  expect(compositor.due()).toBe(false);
  compositor.receive({ type: 'image', id: 3, width: 1, height: 1, source: new Uint8Array(4) });
  compositor.receive({ type: 'image', id: 4, width: 1, height: 1, source: gl.createTexture() });
  compositor.receive(commit(1));
  expect(compositor.due()).toBe(true);
  compositor.receive({ type: 'present', time: 0 });
  expect(compositor.results()).toEqual([{ type: 'accepted', sequence: 1 }]);
  expect(compositor.results()).toEqual([]);
  expect(compositor.due()).toBe(false);
  expect(canvas).toEqual({ width: 200, height: 100 });
  expect(drawElements).toHaveBeenCalledOnce();
  expect(presented).toHaveBeenCalledOnce();
  const before = compositor.live();
  compositor.receive({ type: 'release', id: 3 });
  compositor.receive({ type: 'release', id: 4 });
  expect(compositor.live()).toBe(before - 2);
  compositor.close();
  expect(compositor.live()).toBe(0);
});

it('frees a texture whose message it could not read', async () => {
  const { gl } = context();
  const freed = vi.spyOn(gl, 'deleteTexture');
  const compositor = await openCompositor(module, gl);
  const before = compositor.live();
  const source = gl.createTexture();
  expect(() => compositor.receive({ type: 'image', id: 1, width: -1, height: 1, source })).toThrow('could not read');
  expect(freed).toHaveBeenCalledExactlyOnceWith(source);
  expect(compositor.live()).toBe(before);
  compositor.close();
  expect(compositor.live()).toBe(0);
});

it('refuses a commit on an unknown base and keeps the last picture', async () => {
  const compositor = await openCompositor(module, context().gl);
  compositor.receive(commit(1));
  compositor.receive(commit(3, { base: 2 }));
  compositor.receive(commit(4, { images: [99] }, true));
  expect(compositor.results()).toMatchObject([
    { type: 'accepted', sequence: 1 },
    { type: 'refused', sequence: 3 },
    { type: 'refused', sequence: 4 },
  ]);
  compositor.receive(commit(5, { base: 1 }));
  expect(compositor.results()).toEqual([{ type: 'accepted', sequence: 5 }]);
  compositor.close();
});

it('reports a lost context once, and every later commit', async () => {
  const { gl, lost } = context();
  const compositor = await openCompositor(module, gl);
  compositor.receive(commit(1));
  lost.mockReturnValue(true);
  compositor.receive({ type: 'present', time: 0 });
  compositor.receive(commit(2));
  expect(compositor.results()).toMatchObject([
    { type: 'accepted', sequence: 1 },
    { type: 'failed' },
    { type: 'refused', sequence: 2 },
  ]);
  compositor.close();
});

it('frees a texture that arrived after the context was lost', async () => {
  const { gl, lost } = context();
  const freed = vi.spyOn(gl, 'deleteTexture');
  const compositor = await openCompositor(module, gl);
  compositor.receive(commit(1));
  lost.mockReturnValue(true);
  compositor.receive({ type: 'present', time: 0 });
  const source = gl.createTexture();
  compositor.receive({ type: 'image', id: 1, width: 1, height: 1, source });
  compositor.close();
  expect(freed.mock.calls.filter(([texture]) => texture === source)).toHaveLength(1);
  expect(compositor.live()).toBe(0);
});

const specs: [string, AnimationSpec<number>][] = [
  ['timing', { type: 'timing', duration: 300 }],
  ['a bezier curve', { type: 'timing', duration: 300, curve: { cubicBezier: [0.3, 0, 0.1, 1] } }],
  ['steps', { type: 'timing', duration: 300, curve: { steps: 4, jump: 'start' } }],
  ['a delayed linear curve', { type: 'timing', duration: 300, curve: 'linear', delay: 60, speed: 2 }],
  ['a perceptual spring', { type: 'spring', response: 400, dampingFraction: 0.6 }],
  ['a physical spring', { type: 'spring', mass: 1, stiffness: 180, damping: 12 }],
  ['a repeating timing', { type: 'timing', duration: 50, repeat: 3, autoreverse: true }],
  [
    'keyframes',
    {
      ...{ type: 'keyframes', duration: 300 },
      frames: [
        { offset: 0, value: 0 },
        { offset: 0.5, value: 30, curve: { cubicBezier: [0.3, 0, 0.1, 1] } },
        { offset: 1, value: 10 },
      ],
    },
  ],
  ['decay', { type: 'decay', rate: 0.99 }],
];
it.each(specs)('moves %s as TypeScript does', async (_name, spec) => {
  const compositor = await openCompositor(module, context().gl);
  const change = { layer: 7, property: 'translateX', from: 5, target: 100, velocity: 200 } as const;
  compositor.receive(commit(1, { animations: [{ ...change, spec, id: 1 }] }));
  compositor.results();
  compositor.receive({ type: 'present', time: 110 });
  // Retargeting reports where the motion is.
  compositor.receive(commit(2, { time: 110, animations: [{ layer: 7, property: 'translateX', target: 0 }] }));
  const expected = sample(spec, 5, 100, 110, 200);
  expect(expected.settled).toBe(false);
  const [interrupted] = moved(compositor.results());
  expect(interrupted).toMatchObject({ phase: 'interrupted', layer: 7, property: 'translateX', id: 1 });
  expect(interrupted?.value).toBe(expected.value);
  expect(interrupted?.velocity).toBe(expected.velocity);
  compositor.close();
});

it('scrolls, coasts, and stops for reduced motion', async () => {
  const compositor = await openCompositor(module, context().gl);
  compositor.receive(commit(1, { scrolls: [{ layer: 7, axis: 'y', limit: 500 }] }));
  compositor.receive({ type: 'scroll-by', layer: 7, axis: 'y', distance: 30, time: 10 });
  compositor.receive({ type: 'scroll-to', layer: 7, axis: 'y', offset: 120, time: 20 });
  compositor.receive({ type: 'scroll-to', layer: 7, axis: 'x', offset: 120, time: 20 });
  compositor.receive({ type: 'fling', layer: 7, axis: 'y', velocity: 400, time: 30 });
  expect(compositor.due()).toBe(true);
  compositor.receive({ type: 'reduce-motion', enabled: true, time: 30 });
  const region = { type: 'scrolled', layer: 7, axis: 'y' };
  expect(compositor.results()).toEqual([
    { type: 'accepted', sequence: 1 },
    { ...region, offset: 30, velocity: 0, time: 10, moving: false },
    { ...region, offset: 120, velocity: 0, time: 20, moving: false },
    { ...region, offset: 120, velocity: 400, time: 30, moving: true },
    { ...region, offset: 120, velocity: 0, time: 30, moving: false },
  ]);
  compositor.close();
});

it('draws a layer alone, and leaves it out of the picture', async () => {
  const { gl, canvas, drawElements } = context();
  const presented = vi.fn();
  const compositor = await openCompositor(module, gl, presented);
  const capture = { type: 'capture', layer: 7, x: 0, y: 0, width: 300, height: 50, scale: 1, time: 0 } as const;
  compositor.receive(commit(1));
  compositor.receive(capture);
  expect(drawElements).toHaveBeenCalledOnce();
  expect(presented).toHaveBeenCalledOnce();
  // The layer is wider than the picture, which has to come back at its own size.
  expect(canvas).toEqual({ width: 300, height: 100 });
  expect(compositor.due()).toBe(true);
  compositor.receive({ type: 'omit', layers: [7] });
  compositor.receive({ type: 'present', time: 0 });
  expect(canvas).toEqual({ width: 200, height: 100 });
  expect(drawElements).toHaveBeenCalledOnce();
  compositor.receive({ type: 'omit', layers: [] });
  compositor.receive({ type: 'present', time: 0 });
  expect(drawElements).toHaveBeenCalledTimes(2);
  presented.mockClear();
  for (const wrong of [{ layer: 8 }, { width: 0 }, { scale: NaN }]) compositor.receive({ ...capture, ...wrong });
  expect(presented).not.toHaveBeenCalled();
  expect(compositor.results()).toEqual([{ type: 'accepted', sequence: 1 }]);
  compositor.close();
});

it('draws a tile once, and keeps the retained picture', async () => {
  const { gl, canvas, drawElements } = context();
  const presented = vi.fn();
  const compositor = await openCompositor(module, gl, presented);
  const { commands } = commit(1);
  const picture = { time: 0, width: 60, height: 150, physicalWidth: 120, physicalHeight: 300, images: [], commands };
  compositor.receive(commit(1));
  compositor.receive({ type: 'sketch', picture });
  expect(presented).toHaveBeenCalledOnce();
  expect(canvas).toEqual({ width: 120, height: 300 });
  expect(compositor.due()).toBe(true);
  compositor.receive({ type: 'present', time: 0 });
  expect(canvas).toEqual({ width: 200, height: 100 });
  expect(drawElements).toHaveBeenCalledTimes(2);
  // The next commit builds on the first one, as if nothing had come between.
  compositor.receive(commit(2, { base: 1 }));
  compositor.receive({ type: 'sketch', picture: { ...picture, commands: commands.subarray(1) } });
  expect(compositor.results()).toEqual([
    { type: 'accepted', sequence: 1 },
    { type: 'accepted', sequence: 2 },
    { type: 'refused', sequence: 0, reason: expect.any(Number) },
  ]);
  compositor.close();
});

it('rejects what it cannot encode or read', () => {
  const animate = (change: LayerAnimation) => () => encode(commit(1, { animations: [change] }));
  expect(animate({ layer: 7, property: 'background', target: [0, 0, 0, 1] })).toThrow('background');
  expect(animate({ layer: 7, property: 'opacity', target: { x: 0, y: 1 } })).toThrow('one number');
  const texture = nth([fake<WebGLTexture>('texture', {})], 0);
  expect(() => encode({ type: 'image', id: 1, width: 1, height: 1, source: texture })).toThrow('name');
  expect(() => decode(Float64Array.of(2, 1))).toThrow('half');
  expect(() => decode(Float64Array.of(9))).toThrow('unknown result');
  expect(() => decode(Float64Array.of(3, 1, 7, 99, 1, 0, 0))).toThrow('unknown motion');
});
