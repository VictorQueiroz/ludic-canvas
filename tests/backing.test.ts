import { expect, test } from 'vitest';
import { backingLimit, managedBacking } from '../src/browser/backing.ts';
import { fake } from './support/narrow.ts';
import { glConstants } from './support/webgl-constants.ts';

test('the configured cap never overrides a smaller WebGPU texture or WebGL drawing limit', () => {
  expect(backingLimit(8192, 4096)).toBe(4096);
  expect(backingLimit(512, 4096)).toBe(512);
  const gl = (buffer: number, width: number, height: number) =>
    fake<WebGLRenderingContext>('WebGL', {
      ...glConstants,
      getParameter: (key: number) =>
        key === glConstants.MAX_RENDERBUFFER_SIZE ? buffer : new Int32Array([width, height]),
    });
  expect(backingLimit(1024, 4096, gl(512, 2048, 2048))).toBe(512);
  expect(backingLimit(1024, 4096, gl(2048, 256, 2048))).toBe(256);
  expect(backingLimit(1024, 4096, gl(2048, 2048, 128))).toBe(128);
  expect(backingLimit(1024, 64, gl(2048, 2048, 2048))).toBe(64);
});

test('fractional CSS sizes round once after scaling, without changing the CSS layout grid', () => {
  const before = managedBacking(80.25, 321, 1.5);
  expect(managedBacking(80.25, 321, 1.5, 1024)).toEqual(before);
  const capped = managedBacking(80.25, 321, 1.5, 301);
  expect(capped).toEqual({ width: 75, height: 301, dpr: 301 / 321, layoutScale: before.dpr });
  expect(managedBacking(0, 0, 2, 1)).toEqual({ width: 1, height: 1, dpr: 1, layoutScale: 1 });
});
