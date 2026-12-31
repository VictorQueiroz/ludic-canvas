import { present } from '../../present.ts';
import { backdropRegion } from '../backdrop.ts';
import type { Treatments } from '../../runtime/treatments.ts';
import type { Font } from '../font.ts';
import type { RenderContext, Rgba, TextureResource } from '../../platform/contracts.ts';
declare const GPUTextureUsage: Record<'TEXTURE_BINDING' | 'COPY_DST', GPUTextureUsageFlags>;
declare const GPUBufferUsage: Record<'VERTEX' | 'COPY_DST' | 'UNIFORM', GPUBufferUsageFlags>;

export const STRIDE = 20; // bounds, UV, color, parameters, shape
const CAPACITY = 8192;
type Clip = [number, number, number, number];
interface Range {
  start: number;
  count: number;
  image: GPUTexture;
  clip?: Clip;
}

/** Stream one 80-byte instance per primitive. Adjacent draws share a pass and an upload,
 * including across clip and texture changes. A full page is submitted before reuse. */
export class GpuBatch implements RenderContext {
  readonly shaderClock = true;
  readonly #device: GPUDevice;
  readonly #context: GPUCanvasContext;
  readonly #pipeline: GPURenderPipeline;
  readonly #sampler: GPUSampler;
  readonly #frame: GPUBuffer;
  readonly #buffer: GPUBuffer;
  readonly #uniform = new Float32Array(4);
  readonly #data = new Float32Array(CAPACITY * STRIDE);
  readonly #groups = new WeakMap<GPUTexture, GPUBindGroup>();
  readonly #ranges: Range[] = [];
  #fonts: GPUTexture[] = [];
  #clip?: Clip;
  #count = 0;
  #clear = true;
  #sx = 1;
  #sy = 1;
  #target!: GPUTexture;
  #snapshot?: GPUTexture;
  clearColor: Rgba = [0, 0, 0, 0];
  drawCalls = 0;
  submittedQuads = 0;

  constructor(device: GPUDevice, context: GPUCanvasContext, pipeline: GPURenderPipeline) {
    this.#device = device;
    this.#context = context;
    this.#pipeline = pipeline;
    this.#sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.#frame = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.#buffer = device.createBuffer({
      size: this.#data.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
  }

  setFonts(fonts: Font[]) {
    this.#fonts = fonts.map((f) => f.texture.handle as GPUTexture);
  }

  dispose() {
    this.#snapshot?.destroy();
    this.#context.unconfigure();
    this.#device.destroy();
  }

  begin(width: number, height: number, time: number, physicalWidth = width, physicalHeight = height) {
    if (Math.max(physicalWidth, physicalHeight) > this.#device.limits.maxTextureDimension2D)
      throw new Error('Canvas exceeds WebGPU device limits');
    this.#target = this.#context.getCurrentTexture();
    this.#sx = physicalWidth / width;
    this.#sy = physicalHeight / height;
    this.#clear = true;
    this.#clip = undefined;
    this.#count = this.drawCalls = this.submittedQuads = 0;
    this.#ranges.length = 0;
    this.#uniform[0] = width;
    this.#uniform[1] = height;
    this.#uniform[2] = time;
    this.#device.queue.writeBuffer(this.#frame, 0, this.#uniform);
  }

  setClip(rect?: Clip) {
    if (!rect) {
      this.#clip = undefined;
      return;
    }
    const [x, y, w, h] = rect;
    const left = Math.max(0, Math.floor(x * this.#sx));
    const top = Math.max(0, Math.floor(y * this.#sy));
    this.#clip = [
      left,
      top,
      Math.min(this.#target.width, Math.ceil((x + w) * this.#sx)) - left,
      Math.min(this.#target.height, Math.ceil((y + h) * this.#sy)) - top,
    ];
  }

  #group(image: GPUTexture) {
    let group = this.#groups.get(image);
    if (!group) {
      const fonts = this.#fonts;
      group = this.#device.createBindGroup({
        layout: this.#pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.#frame } },
          { binding: 1, resource: this.#sampler },
          ...[image, ...[0, 1, 2, 3].map((i) => fonts[i] ?? present(fonts[0], 'font texture'))].map((texture, i) => ({
            binding: i + 2,
            resource: texture.createView(),
          })),
        ],
      });
      this.#groups.set(image, group);
    }
    return group;
  }

  end() {
    if (!this.#clear && !this.#count) return;
    const device = this.#device;
    const encoder = device.createCommandEncoder();
    const target = this.#target;
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: target.createView(),
          loadOp: this.#clear ? 'clear' : 'load',
          storeOp: 'store',
          clearValue: [...this.clearColor],
        },
      ],
    });
    if (this.#count) {
      device.queue.writeBuffer(this.#buffer, 0, this.#data, 0, this.#count * STRIDE);
      pass.setPipeline(this.#pipeline);
      pass.setVertexBuffer(0, this.#buffer);
      for (const range of this.#ranges) {
        const [left, top, w, h] = range.clip ?? [0, 0, target.width, target.height];
        pass.setScissorRect(left, top, w, h);
        pass.setBindGroup(0, this.#group(range.image));
        pass.draw(4, range.count, 0, range.start);
      }
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    this.#clear = false;
    this.submittedQuads += this.#count;
    this.drawCalls += this.#ranges.length;
    this.#count = 0;
    this.#ranges.length = 0;
  }

  #quad(
    x: number,
    y: number,
    w: number,
    h: number,
    color: Rgba,
    params: Rgba,
    shape: Rgba,
    uv?: readonly number[],
    image?: GPUTexture,
  ) {
    if (color[3] <= 0 && params[0] < 6) return;
    const clip = this.#clip;
    if (clip && (clip[2] <= 0 || clip[3] <= 0)) return;
    if (this.#count === CAPACITY) this.end();
    let range = this.#ranges.at(-1);
    if (!range || range.clip !== clip || (image && image !== range.image)) {
      // A font is always available as an unused texture binding.
      range = { start: this.#count, count: 0, clip, image: image ?? present(this.#fonts[0], 'font texture') };
      this.#ranges.push(range);
    }
    const offset = this.#count++ * STRIDE;
    range.count++;
    this.#data.set([x, y, w, h], offset);
    if (uv) this.#data.set(uv, offset + 4);
    this.#data.set(color, offset + 8);
    this.#data.set(params, offset + 12);
    this.#data.set(shape, offset + 16);
  }

  backdrop(x: number, y: number, w: number, h: number, shape: Treatments, sigma: number, opacity: number) {
    const { width, height, format } = this.#target;
    const region = backdropRegion(width, height, this.#sx, this.#sy, x, y, w, h, sigma, shape);
    if (!region) return;
    this.end();
    const device = this.#device;
    if (this.#snapshot?.width !== width || this.#snapshot.height !== height) {
      this.#snapshot?.destroy();
      this.#snapshot = device.createTexture({
        format,
        size: [width, height],
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
    }
    const encoder = device.createCommandEncoder();
    const origin = { x: region.x, y: region.y };
    encoder.copyTextureToTexture({ texture: this.#target, origin }, { texture: this.#snapshot, origin }, [
      region.w,
      region.h,
    ]);
    device.queue.submit([encoder.finish()]);
    const { overhang, flags, radii } = shape;
    this.#quad(
      x,
      y,
      w,
      h,
      [0, 0, 0, opacity],
      [flags | (1 << 14), 0, Math.max(overhang.left, overhang.right), Math.max(overhang.top, overhang.bottom)],
      radii,
      [width, height, sigma * this.#sx, sigma * this.#sy],
      this.#snapshot,
    );
  }

  innerGlow(
    x: number,
    y: number,
    w: number,
    h: number,
    color: Rgba,
    { flags, radii, overhang }: Treatments,
    light: Rgba,
    edgeFade: number,
  ) {
    if (color[3] <= 0) return;
    this.#quad(
      x,
      y,
      w,
      h,
      color,
      [flags | (1 << 13), -edgeFade, Math.max(overhang.left, overhang.right), Math.max(overhang.top, overhang.bottom)],
      radii,
      light,
    );
  }

  surface(
    x: number,
    y: number,
    w: number,
    h: number,
    top: Rgba,
    bottom: Rgba,
    { flags, radii, overhang }: Treatments,
    stroke: number,
  ) {
    if (top[3] <= 0 && bottom[3] <= 0) return;
    this.#quad(
      x,
      y,
      w,
      h,
      top,
      [flags, stroke, Math.max(overhang.left, overhang.right), Math.max(overhang.top, overhang.bottom)],
      radii,
      bottom,
    );
  }
  rect(x: number, y: number, w: number, h: number, color: Rgba, radius = 0) {
    this.#quad(x, y, w, h, color, [0, 0, 0, 0], [w / 2, h / 2, Math.min(radius, w / 2, h / 2), 0]);
  }
  arc(
    cx: number,
    cy: number,
    radius: number,
    width: number,
    color: Rgba,
    direction: readonly [number, number, number, number],
  ) {
    const extent = radius + width / 2;
    this.#quad(cx - extent, cy - extent, extent * 2, extent * 2, color, [1, radius, width / 2, 1], direction);
  }
  ring(x: number, y: number, w: number, h: number, color: Rgba, radius: number, width: number) {
    if (width > 0) this.#quad(x, y, w, h, color, [1, 0, 0, 0], [w / 2, h / 2, Math.min(radius, w / 2, h / 2), width]);
  }
  image(
    texture: TextureResource,
    x: number,
    y: number,
    w: number,
    h: number,
    uv: Rgba,
    tint: Rgba,
    radius = 0,
    desaturate = 0,
    darken = 0,
  ) {
    this.#quad(
      x,
      y,
      w,
      h,
      tint,
      [2, desaturate, darken, 0],
      [w / 2, h / 2, Math.min(radius, w / 2, h / 2), 0],
      uv,
      texture.handle as GPUTexture,
    );
  }
  glyph(
    font: Font,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    uv: readonly number[],
    color: Rgba,
    pxRange: number,
    weight = 0,
  ) {
    this.#quad(x0, y0, x1 - x0, y1 - y0, color, [3, font.index, pxRange, weight], [0, 0, 0, 0], uv);
  }
  glow(cx: number, cy: number, rx: number, ry: number, color: Rgba, falloff = 3, pulse = 0, phase = 0, linear = false) {
    this.#quad(cx - rx, cy - ry, rx * 2, ry * 2, color, [4, phase, Number(linear), 0], [rx, ry, falloff, pulse]);
  }
  line(x1: number, y1: number, x2: number, y2: number, width: number, color: Rgba, dash = 0, speed = 0) {
    const dx = x2 - x1,
      dy = y2 - y1,
      len = Math.hypot(dx, dy) || 1e-3;
    this.#quad(
      (x1 + x2) / 2,
      (y1 + y2) / 2,
      dx / len,
      dy / len,
      color,
      [5, speed, 0, 0],
      [len / 2, width / 2, dash, 0],
    );
  }
  gradient(x: number, y: number, w: number, h: number, top: Rgba, bottom: Rgba, radius = 0) {
    const a = bottom[3] || 1e-6;
    this.#quad(
      x,
      y,
      w,
      h,
      top,
      [6, bottom[0] / a, bottom[1] / a, bottom[2] / a],
      [w / 2, h / 2, Math.min(radius, w / 2, h / 2), bottom[3]],
    );
  }
}
