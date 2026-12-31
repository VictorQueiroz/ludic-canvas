import { afterEach, expect, it, vi } from 'vitest';
import { createWebGPU } from '../src/gfx/webgpu/device.ts';
import { fake } from './support/narrow.ts';

afterEach(() => vi.unstubAllGlobals());

it('releases the failed pipeline device and leaves the destination and fallback untouched', async () => {
  const failure = new Error('pipeline creation failed');
  const device = {
    addEventListener: vi.fn(),
    createShaderModule: vi.fn(),
    createRenderPipelineAsync: vi.fn().mockRejectedValue(failure),
    destroy: vi.fn(),
  };
  const requestDevice = vi.fn().mockResolvedValue(device);
  vi.stubGlobal('navigator', {
    gpu: {
      getPreferredCanvasFormat: () => 'rgba8unorm',
      requestAdapter: async () => ({ features: new Set(), requestDevice }),
    },
  });
  const getContext = vi.fn(),
    skip = vi.fn();
  await expect(
    createWebGPU(
      fake<HTMLCanvasElement>('canvas', { getContext }),
      new AbortController().signal,
      vi.fn(),
      vi.fn(),
      skip,
    ),
  ).rejects.toBe(failure);
  expect(requestDevice).toHaveBeenCalledWith({ requiredFeatures: [] });
  expect(getContext).not.toHaveBeenCalled();
  expect(skip).not.toHaveBeenCalled();
  expect(device.destroy).toHaveBeenCalledOnce();
});
