import type { TextureUploader } from '../textures.ts';
import { throwIfAborted } from '../../resources.ts';
import { shader } from './shader.ts';
import { GpuBatch, STRIDE } from './batch.ts';
// DOM declarations include the flag types but not their runtime namespaces.
declare const GPUTextureUsage: Record<
  'TEXTURE_BINDING' | 'COPY_SRC' | 'COPY_DST' | 'RENDER_ATTACHMENT',
  GPUTextureUsageFlags
>;

function textures(device: GPUDevice): TextureUploader {
  const maxSize = () => device.limits.maxTextureDimension2D;
  return {
    maxSize,
    release: (handle) => (handle as GPUTexture).destroy(),
    upload(source, options) {
      const { width, height } = source;
      const limit = Math.min(options.maxSize, maxSize());
      if (!width || !height || width > limit || height > limit)
        throw new Error(`Texture dimensions ${width} x ${height} exceed the supported limit ${limit}`);
      const old = options.into as GPUTexture | undefined;
      // Texture dimensions are immutable on this backend. Keep the previous image
      // alive until a resize succeeds, and reuse its allocation otherwise.
      const handle =
        old && old.width === width && old.height === height
          ? old
          : device.createTexture({
              format: 'rgba8unorm',
              size: [width, height],
              usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
            });
      try {
        device.queue.copyExternalImageToTexture(
          { source },
          { texture: handle, premultipliedAlpha: options.premultiply },
          [width, height],
        );
      } catch (error) {
        if (old !== handle) handle.destroy();
        throw error;
      }
      if (old !== handle) old?.destroy();
      return { handle, width, height, bytes: width * height * 4 };
    },
  };
}

/** Request only supported features. Do not claim the canvas until the pipeline is ready. */
export async function createWebGPU(
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  report: (error: unknown) => void,
  lost: () => void,
  allowFallback = false,
) {
  let context: GPUCanvasContext | null = null;
  let device: GPUDevice | undefined;
  try {
    throwIfAborted(signal);
    const adapter = await navigator.gpu?.requestAdapter();
    throwIfAborted(signal);
    if (!adapter) throw new Error('WebGPU adapter unavailable; use a secure context with a supported GPU');
    const half = adapter.features.has('shader-f16');
    device = await adapter.requestDevice({ requiredFeatures: half ? ['shader-f16'] : [] });
    throwIfAborted(signal);
    device.addEventListener('uncapturederror', (event) => report(event.error), { signal });
    const format = navigator.gpu.getPreferredCanvasFormat();
    const module = device.createShaderModule({ code: shader(half) });
    const blend: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
    const pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vertex',
        buffers: [
          {
            arrayStride: STRIDE * 4,
            stepMode: 'instance',
            attributes: [0, 1, 2, 3, 4].map((shaderLocation) => ({
              shaderLocation,
              offset: shaderLocation * 16,
              format: 'float32x4' as const,
            })),
          },
        ],
      },
      fragment: { module, entryPoint: 'fragment', targets: [{ format, blend: { alpha: blend, color: blend } }] },
      primitive: { topology: 'triangle-strip' },
    });
    throwIfAborted(signal);
    context = canvas.getContext('webgpu') as GPUCanvasContext | null;
    if (!context) throw new Error('WebGPU canvas unavailable');
    context.configure({
      device,
      format,
      alphaMode: 'premultiplied',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    void device.lost.then(() => {
      if (!signal.aborted) lost();
    });
    return { batch: new GpuBatch(device, context, pipeline), uploader: textures(device) };
  } catch (error) {
    context?.unconfigure();
    device?.destroy();
    // After a successful getContext the surface can never be rebound to WebGL.
    throwIfAborted(signal);
    if (allowFallback && !context) return undefined;
    throw error;
  }
}
