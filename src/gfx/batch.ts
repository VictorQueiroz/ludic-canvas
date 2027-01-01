// The mixed UI batcher draws every 2D primitive the interface
// needs — SDF rounded rects and borders, images with rounded clipping, MSDF
// glyphs from four font atlases, soft glows, dashed capsule lines and
// gradients — as quads in a single dynamic vertex buffer. Image, clip and
// light changes, dense instanced runs and backdrop sampling can split a batch.
//
// All coordinates are device pixels, origin top-left.

import { eachRect, rectsOneByOne } from '../platform/commands.ts';
import { rectFloats, rectInstances, rectProgram, roundRectDistance } from './rect-instances.ts';
import type { RectRun, RenderContext } from '../platform/contracts.ts';
import type { Treatments } from '../runtime/treatments.ts';
import { vertexArrays, isWebGL2 } from './webgl.ts';
import type { Font } from './font.ts';
import { backdropRegion } from './backdrop.ts';
import { createTexture, createProgram, fragmentPrecision, type GL, type Program, type Texture } from './gl.ts';

export type Rgba = readonly [number, number, number, number];

const enum_ = {
  rect: 0,
  ring: 1,
  image: 2,
  glyph: 3,
  glow: 4,
  line: 5,
  gradient: 6,
  surface: 7,
  innerGlow: 8,
  backdrop: 9,
} as const;
const FLOATS = 18; // pos2 uv2 color4 params4 shape4 local2
const MAX_QUADS = 8192;
/** A border leaves its middle out once that saves more pixels than three extra quads cost. */
const HOLLOW_PIXELS = 4096;
const ringParams = [enum_.ring, 0, 0, 0] as const;
// Root-owned CPU snapshots and GPU buffers are each bounded by this budget.
const RETAINED_BYTES = 4 * 1024 * 1024;

interface RetainedBatch {
  buffer: WebGLBuffer;
  words: Uint32Array;
}

interface RetainedScope {
  key: string;
  previous?: RetainedScope;
  next?: RetainedScope;
  eviction?: MapIterator<[number, RetainedBatch]>;
  batches: Map<number, RetainedBatch>;
  bytes: number;
}

const VERTEX = `
attribute vec2 a_pos;
attribute vec2 a_uv;
attribute vec4 a_color;
attribute vec4 a_params;
attribute vec4 a_shape;
attribute vec2 a_local;
uniform vec2 u_viewport;
varying vec2 v_uv;
varying vec4 v_color;
varying vec4 v_params;
varying vec4 v_shape;
varying vec2 v_local;
void main() {
  vec2 clip = a_pos / u_viewport * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  v_uv = a_uv; v_color = a_color; v_params = a_params; v_shape = a_shape; v_local = a_local;
}`;

const FRAGMENT = (precision: string) => `${precision}
uniform sampler2D u_image;
uniform sampler2D u_font0;
uniform sampler2D u_font1;
uniform sampler2D u_font2;
uniform sampler2D u_font3;
uniform float u_time;
uniform vec4 u_light;
varying vec2 v_uv;
varying vec4 v_color;
varying vec4 v_params;
varying vec4 v_shape;
varying vec2 v_local;

${roundRectDistance}
// Mirror into the nearest corner. The low byte selects arcs; the next
// nibble omits straight borders. Keep them split for mediump WebGL 1.
float surfaceCoverage() {
  bool right = v_local.x > 0.0;
  bool bottom = v_local.y > 0.0;
  vec2 radii = bottom ? v_shape.zw : v_shape.xy;
  float r = right ? radii.y : radii.x;
  float divisor = (bottom ? 16.0 : 1.0) * (right ? 4.0 : 1.0);
  float kind = mod(floor((v_params.y + 0.5) / divisor), 4.0);
  float edges = v_params.z + 0.5;
  bool xBorder = mod(floor(edges / (right ? 2.0 : 8.0)), 2.0) < 1.0;
  bool yBorder = mod(floor(edges / (bottom ? 4.0 : 1.0)), 2.0) < 1.0;
  float stroke = v_params.w;
  vec2 p = v_uv - abs(v_local);
  float inside = min(p.x,p.y);
  if (kind >= 2.0 && r > 0.0) {
    if (kind == 3.0) {
      p = p.yx;
      bool swapBorder = xBorder;
      xBorder = yBorder;
      yBorder = swapBorder;
    }
    float arc = length(max(vec2(p.x+r,r-p.y),vec2(0.0))) - r;
    inside = min(arc,p.x+r);
    if (stroke <= 0.0 || yBorder) inside = min(inside,p.y);
    // Either adjoining stroke owns the arc, but not the omitted straight edge.
    if (p.y < r) p.y = min(p.y,arc);
    p.x = arc;
  } else if (r > 0.0 && max(p.x,p.y) < r) {
    inside = kind == 0.0 ? r - length(vec2(r)-p) : min(inside,length(p)-r);
    p = vec2(inside);
  }
  float coverage = clamp(0.5 + inside,0.0,1.0);
  if (stroke < 0.0) return coverage * smoothstep(0.0,-stroke,inside);
  if (stroke == 0.0) return coverage;
  if (!xBorder && !yBorder) return 0.0;
  float inset = xBorder && yBorder ? min(p.x,p.y) : xBorder ? p.x : p.y;
  return coverage * clamp(0.5 + stroke - inset,0.0,1.0);
}
float median(float r, float g, float b) { return max(min(r, g), min(max(r, g), b)); }

void main() {
  float mode = v_params.x;
  if (mode < 0.5) {                       // filled rounded rect
    float d = sdRoundRect(v_local, v_shape.xy, v_shape.z);
    gl_FragColor = v_color * clamp(0.5 - d, 0.0, 1.0);
  } else if (mode < 1.5) {                // border ring
    if (v_params.w > 0.0) {
      // Reflect about the arc bisector. Beyond the endpoint, use the
      // round cap's distance instead of the circle's radial distance.
      vec2 q = vec2(dot(v_local,v_shape.xy), abs(dot(v_local,vec2(-v_shape.y,v_shape.x))));
      float dist = q.y*v_shape.z > q.x*v_shape.w
        ? length(q-v_params.y*v_shape.zw) : abs(length(q)-v_params.y);
      // One device pixel can contain both edges of a thin stroke.
      gl_FragColor = v_color * min(2.0 * v_params.z,clamp(0.5 + v_params.z - dist,0.0,1.0));
      return;
    }
    float d = sdRoundRect(v_local, v_shape.xy, v_shape.z);
    float a = min(v_shape.w,clamp(min(0.5 - d,0.5 + d + v_shape.w),0.0,1.0));
    gl_FragColor = v_color * a;
  } else if (mode < 2.5) {                // image, rounded clip, desaturate
    vec4 t = texture2D(u_image, v_uv);
    float l = dot(t.rgb, vec3(0.299, 0.587, 0.114));
    t.rgb = mix(t.rgb, vec3(l), v_params.y);
    t.rgb *= 1.0 - v_params.z;            // darken
    float d = sdRoundRect(v_local, v_shape.xy, v_shape.z);
    gl_FragColor = t * v_color * clamp(0.5 - d, 0.0, 1.0);
  } else if (mode < 3.5) {                // MSDF glyph
    float f = v_params.y;
    vec4 s;
    if (f < 0.5) s = texture2D(u_font0, v_uv);
    else if (f < 1.5) s = texture2D(u_font1, v_uv);
    else if (f < 2.5) s = texture2D(u_font2, v_uv);
    else s = texture2D(u_font3, v_uv);
    float sd = median(s.r, s.g, s.b) - 0.5 + v_params.w;   // w: weight (embolden)
    float a = clamp(sd * v_params.z + 0.5, 0.0, 1.0);       // z: screen px range
    gl_FragColor = v_color * a;
  } else if (mode < 4.5) {                // soft glow ellipse
    vec2 q = v_local / v_shape.xy;
    float r2 = dot(q, q);
    float a = v_params.z > 0.5 ? max(0.0, 1.0 - sqrt(r2)) : exp(-r2 * v_shape.z) * (1.0 - smoothstep(0.7, 1.0, sqrt(r2)));
    float pulse = 1.0 + v_shape.w * sin(u_time * 2.2 + v_params.y);
    gl_FragColor = v_color * a * pulse;
  } else if (mode < 5.5) {                // capsule line, optional marching dashes
    float hx = v_shape.x;
    float d = length(vec2(max(abs(v_local.x) - hx, 0.0), v_local.y)) - v_shape.y;
    float a = clamp(0.5 - d, 0.0, 1.0);
    if (v_shape.z > 0.0) {
      float t = mod(v_local.x + hx - u_time * v_params.y, v_shape.z);
      a *= smoothstep(0.0, 1.0, t) * (1.0 - smoothstep(v_shape.z * 0.55 - 1.0, v_shape.z * 0.55, t));
    }
    gl_FragColor = v_color * a;
  } else if (mode < 6.5) {                // vertical gradient, rounded
    float d = sdRoundRect(v_local, v_shape.xy, v_shape.z);
    float t = clamp(v_local.y / (2.0 * v_shape.y) + 0.5, 0.0, 1.0);
    vec4 c = mix(v_color, vec4(v_params.yzw, 1.0) * v_shape.w, t);
    gl_FragColor = c * clamp(0.5 - d, 0.0, 1.0);
  } else {
    float coverage = surfaceCoverage();
    if (mode > 8.5) {
      vec4 sum = vec4(0.0);
      float total = 0.0;
      for (int y = -3; y <= 3; y++) {
        for (int x = -3; x <= 3; x++) {
          vec2 q = vec2(float(x),float(y)) * (2.0/3.0);
          float weight = exp(-0.5 * dot(q,q));
          sum += texture2D(u_image,(gl_FragCoord.xy + q * u_light.zw) / u_light.xy) * weight;
          total += weight;
        }
      }
      gl_FragColor = sum * (v_color.a * coverage / total);
      return;
    }
    if (mode > 7.5) {
      vec2 offset = (v_local + v_uv - u_light.xy) / u_light.z;
      coverage *= mix(exp(-0.5 * dot(offset,offset)),1.0,u_light.w);
    }
    gl_FragColor = v_color * coverage;
  }
}`;

/** What batches on one context can share: compiled shaders, quad indices and the memory vertices are staged in. */
export class BatchResources {
  readonly gl: GL;
  readonly program: Program;
  readonly indices: WebGLBuffer;
  readonly arrays: ReturnType<typeof vertexArrays>;
  readonly data = new Float32Array(MAX_QUADS * 4 * FLOATS);
  #rects: Program | null | undefined;
  #disposed = false;

  constructor(gl: GL) {
    this.gl = gl;
    this.program = createProgram(gl, VERTEX, FRAGMENT(fragmentPrecision(gl)));
    const buffer = gl.createBuffer();
    if (!buffer) {
      gl.deleteProgram(this.program.handle);
      throw new Error('Unable to allocate WebGL batch resources');
    }
    this.indices = buffer;
    const indices = new Uint16Array(MAX_QUADS * 6);
    for (let i = 0, v = 0; i < indices.length; i += 6, v += 4) {
      indices.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], i);
    }
    const arrays = (this.arrays = vertexArrays(gl));
    const previous = arrays?.current() ?? null;
    arrays?.bind(null);
    const previousBuffer = gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
    try {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    } catch (error) {
      this.dispose();
      throw error;
    } finally {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, previousBuffer);
      arrays?.bind(previous);
    }
  }

  /** Compiled when a batch first draws a dense run. Null where the driver rejects it. */
  get rects() {
    if (this.#rects === undefined) this.#rects = rectProgram(this.gl);
    return this.#rects;
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.gl.deleteBuffer(this.indices);
    this.gl.deleteProgram(this.program.handle);
    if (this.#rects) this.gl.deleteProgram(this.#rects.handle);
  }
}

export class UiBatch {
  readonly shaderClock = true;
  readonly #gl: GL;
  readonly #resources: BatchResources;
  readonly #shared: boolean;
  readonly #program: Program;
  readonly #vbo: WebGLBuffer;
  readonly #ibo: WebGLBuffer;
  readonly #arrays: ReturnType<typeof vertexArrays>;
  #vertexSource?: WebGLBuffer;
  #instances?: ReturnType<typeof rectInstances>;
  readonly #instancing: ANGLE_instanced_arrays | null;
  readonly #vao: WebGLVertexArrayObjectOES | null;
  #previousVao: WebGLVertexArrayObjectOES | null = null;
  #disposed = false;
  readonly #data: Float32Array<ArrayBuffer>;
  readonly #words: Uint32Array<ArrayBuffer>;
  readonly #retained = new Map<string, RetainedScope>();
  #scope!: RetainedScope;
  #oldest?: RetainedScope;
  #newest?: RetainedScope;
  #retainedBytes = 0;
  #batchIndex = 0;
  #quads = 0;
  #image: Texture | undefined;
  #light?: Rgba;
  #fonts: Font[] = [];
  #clip: [number, number, number, number] | undefined;
  #viewport: [number, number] = [1, 1];
  #physical: [number, number] = [1, 1];
  #time = 0;
  drawCalls = 0;
  submittedQuads = 0;

  #snapshot?: Texture;
  readonly backdrop?: RenderContext['backdrop'];

  /** Shared resources outlive this batch. Without them it makes its own. */
  constructor(gl: GL, owned = false, shared?: BatchResources) {
    if (owned) this.backdrop = this.#captureBackdrop;
    this.#gl = gl;
    this.#shared = !!shared;
    const resources = (this.#resources = shared ?? new BatchResources(gl));
    this.#program = resources.program;
    this.#ibo = resources.indices;
    this.#data = resources.data;
    this.#words = new Uint32Array(resources.data.buffer);
    this.#arrays = resources.arrays;
    this.#instancing = this.#arrays ? null : gl.getExtension('ANGLE_instanced_arrays');
    this.#vao = this.#arrays?.create() ?? null;
    const vbo = gl.createBuffer();
    if (!vbo || (this.#arrays && !this.#vao)) {
      if (vbo) gl.deleteBuffer(vbo);
      if (this.#vao) this.#arrays?.release(this.#vao);
      if (!shared) resources.dispose();
      throw new Error('Unable to allocate WebGL batch resources');
    }
    this.#vbo = vbo;
    if (!this.#arrays) return;
    const previous = this.#arrays.current();
    this.#arrays.bind(this.#vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.#ibo);
    this.#arrays.bind(previous);
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#instances?.dispose();
    for (const scope of this.#retained.values()) {
      for (const entry of scope.batches.values()) this.#gl.deleteBuffer(entry.buffer);
      scope.batches.clear();
      scope.bytes = 0;
      scope.eviction = undefined;
      scope.previous = scope.next = undefined;
    }
    this.#retained.clear();
    this.#oldest = this.#newest = undefined;
    this.#retainedBytes = 0;
    if (this.#snapshot) this.#gl.deleteTexture(this.#snapshot.handle);
    this.#gl.deleteBuffer(this.#vbo);
    if (!this.#shared) this.#resources.dispose();
    if (this.#vao) this.#arrays?.release(this.#vao);
  }

  setFonts(fonts: Font[]) {
    this.#fonts = fonts;
  }

  begin(width: number, height: number, time: number, physicalWidth = width, physicalHeight = height) {
    const key = `${width}:${height}:${physicalWidth}:${physicalHeight}`;
    this.#scope = this.#retained.get(key) ?? { key, batches: new Map(), bytes: 0 };
    this.#retained.set(key, this.#scope);
    this.#scope.eviction = undefined;
    this.#recent(this.#scope);
    this.#viewport = [width, height];
    this.#physical = [physicalWidth, physicalHeight];
    this.#time = time;
    this.#quads = 0;
    this.#batchIndex = 0;
    this.#image = undefined;
    this.#light = undefined;
    this.#clip = undefined;
    this.drawCalls = 0;
    this.submittedQuads = 0;
    const gl = this.#gl;
    if (this.#arrays) {
      this.#previousVao = this.#arrays.current();
      this.#arrays.bind(this.#vao);
    } else {
      const count = gl.getParameter(gl.MAX_VERTEX_ATTRIBS) as number;
      for (let index = 0; index < count; index++) gl.disableVertexAttribArray(index);
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  end() {
    try {
      this.flush();
    } finally {
      for (const [index, entry] of this.#scope.batches)
        if (index >= this.#batchIndex) this.#releaseRetained(this.#scope, index, entry);
      if (!this.#scope.batches.size) this.#removeScope(this.#scope);
      this.#gl.disable(this.#gl.SCISSOR_TEST);
      this.#arrays?.bind(this.#previousVao);
    }
  }

  /** Clip subsequent primitives to a device-pixel rectangle (undefined = none). */
  setClip(rect: [number, number, number, number] | undefined) {
    const same =
      rect === this.#clip ||
      (rect &&
        this.#clip &&
        rect[0] === this.#clip[0] &&
        rect[1] === this.#clip[1] &&
        rect[2] === this.#clip[2] &&
        rect[3] === this.#clip[3]);
    if (same) return;
    this.flush();
    this.#clip = rect;
  }

  // ── Primitives ─────────────────────────────────────────────────────────────

  #captureBackdrop(x: number, y: number, w: number, h: number, shape: Treatments, sigma: number, opacity: number) {
    const gl = this.#gl;
    const [width, height] = this.#physical;
    const sx = width / this.#viewport[0],
      sy = height / this.#viewport[1];
    const region = backdropRegion(width, height, sx, sy, x, y, w, h, sigma, shape);
    if (!region) return;
    this.flush();
    if (this.#snapshot?.width !== width || this.#snapshot.height !== height) {
      if (Math.max(width, height) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return;
      if (this.#snapshot) gl.deleteTexture(this.#snapshot.handle);
      this.#snapshot = undefined;
      this.#snapshot = createTexture(gl, { width, height, data: null }, { maxSize: Math.max(width, height) });
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.#snapshot.handle);
    const bottom = height - region.y - region.h;
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, region.x, bottom, region.x, bottom, region.w, region.h);
    this.#image = this.#snapshot;
    this.#light = [width, height, sigma * sx, sigma * sy];
    const color = [0, 0, 0, opacity] as const;
    this.surface(x, y, w, h, color, color, shape, 0, enum_.backdrop);
  }

  innerGlow(x: number, y: number, w: number, h: number, color: Rgba, shape: Treatments, light: Rgba, edgeFade: number) {
    if (color[3] <= 0) return;
    // Keep ordinary quads compact. Only changing lights need another uniform.
    const current = this.#light;
    if (current && light.some((v, i) => v !== current[i])) this.flush();
    this.#ensure();
    this.#light = light;
    this.surface(x, y, w, h, color, color, shape, -edgeFade, enum_.innerGlow);
  }

  // Reuse the existing attributes: UV holds the original half extents,
  // color interpolates vertically and local coordinates include flare padding.
  surface(
    x: number,
    y: number,
    w: number,
    h: number,
    top: Rgba,
    bottom: Rgba,
    { flags, radii, overhang }: Treatments,
    stroke: number,
    mode: number = enum_.surface,
  ) {
    if (top[3] <= 0 && bottom[3] <= 0) return;
    const u = w / 2,
      v = h / 2;
    const hx = u + 1 + Math.max(overhang.left, overhang.right);
    const hy = v + 1 + Math.max(overhang.top, overhang.bottom);
    const cx = x + u,
      cy = y + v;
    const params: readonly [number, number, number, number] = [mode, flags & 255, (flags >> 8) & 15, stroke];
    const strip = (start: number, end: number, a: Rgba, b: Rgba) => {
      this.#ensure();
      let o = this.#quads * 4 * FLOATS;
      o = this.#vertex(o, cx - hx, cy + start, u, v, a, params, radii, -hx, start);
      o = this.#vertex(o, cx + hx, cy + start, u, v, a, params, radii, hx, start);
      o = this.#vertex(o, cx - hx, cy + end, u, v, b, params, radii, -hx, end);
      this.#vertex(o, cx + hx, cy + end, u, v, b, params, radii, hx, end);
      this.#quads++;
    };
    // Clamp gradients outside the authored box without widening every vertex
    // to carry a second RGBA endpoint. Solid fills and strokes keep one quad.
    if (top === bottom) strip(-hy, hy, top, bottom);
    else {
      strip(-hy, -v, top, top);
      strip(-v, v, top, bottom);
      strip(v, hy, bottom, bottom);
    }
  }

  rects(run: RectRun) {
    // A 128-rectangle run saves about 30 KiB on a full upload. Keep smaller
    // runs in the mixed batch rather than splitting it for a few rectangles.
    // Never install divisors in a shared VAO: require both WebGL 1 extensions.
    if (run.count < 128 || !this.#arrays) return rectsOneByOne(this, run);
    if (this.#instances === undefined) this.#instances = rectInstances(this.#gl, this.#arrays, this.#resources.rects);
    const instances = this.#instances;
    if (!instances) return rectsOneByOne(this, run);
    this.flush();
    const data = this.#data;
    let count = 0;
    const submit = () => {
      instances.draw(this.#vertices(count * rectFloats), count);
      this.submittedQuads += count;
      this.drawCalls++;
      count = 0;
    };
    try {
      this.#applyClip();
      instances.begin(...this.#viewport);
      eachRect(run, (x, y, w, h, c, radius) => {
        if (c[3] <= 0) return;
        const i = count * rectFloats;
        data[i] = x - 1;
        data[i + 1] = y - 1;
        data[i + 2] = x + w + 1;
        data[i + 3] = y + h + 1;
        data.set(c, i + 4);
        data[i + 8] = w / 2;
        data[i + 9] = h / 2;
        data[i + 10] = Math.min(radius, w / 2, h / 2);
        if (++count === MAX_QUADS) submit();
      });
      if (count) submit();
    } finally {
      this.#arrays.bind(this.#vao);
    }
  }

  rect(x: number, y: number, w: number, h: number, color: Rgba, radius = 0) {
    if (color[3] <= 0) return;
    this.#quad(
      x,
      y,
      w,
      h,
      color,
      [enum_.rect, 0, 0, 0],
      [w / 2, h / 2, Math.min(radius, w / 2, h / 2), 0],
      0,
      0,
      1,
      1,
      1,
    );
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
    this.#quad(
      cx - extent,
      cy - extent,
      extent * 2,
      extent * 2,
      color,
      [enum_.ring, radius, width / 2, 1],
      direction,
      0,
      0,
      1,
      1,
      1,
    );
  }

  ring(x: number, y: number, w: number, h: number, color: Rgba, radius: number, width: number) {
    if (color[3] <= 0 || width <= 0) return;
    const r = Math.min(radius, w / 2, h / 2);
    const shape: readonly [number, number, number, number] = [w / 2, h / 2, r, width];
    // Nothing is drawn further in than the stroke and its antialiasing, or the corners. The seams lie on whole
    // pixels: a rasterizer moves others to its own grid, which would shift the distances between them.
    const edge = Math.max(r, width + 1);
    const left = Math.ceil(x + edge),
      top = Math.ceil(y + edge),
      right = Math.floor(x + w - edge),
      bottom = Math.floor(y + h - edge);
    if (right <= left || bottom <= top || (right - left) * (bottom - top) < HOLLOW_PIXELS) {
      this.#quad(x, y, w, h, color, ringParams, shape, 0, 0, 1, 1, 1);
      return;
    }
    // Shading the empty middle of a large border costs as much as filling it. Cover only the frame:
    // two full-width bands and the two sides between them, which share edges and never overlap.
    const cx = x + w / 2,
      cy = y + h / 2;
    const band = (x0: number, y0: number, x1: number, y1: number) => {
      this.#ensure();
      let o = this.#quads * 4 * FLOATS;
      o = this.#vertex(o, x0, y0, 0, 0, color, ringParams, shape, x0 - cx, y0 - cy);
      o = this.#vertex(o, x1, y0, 1, 0, color, ringParams, shape, x1 - cx, y0 - cy);
      o = this.#vertex(o, x0, y1, 0, 1, color, ringParams, shape, x0 - cx, y1 - cy);
      this.#vertex(o, x1, y1, 1, 1, color, ringParams, shape, x1 - cx, y1 - cy);
      this.#quads++;
    };
    band(x - 1, y - 1, x + w + 1, top);
    band(x - 1, top, left, bottom);
    band(right, top, x + w + 1, bottom);
    band(x - 1, bottom, x + w + 1, y + h + 1);
  }

  gradient(x: number, y: number, w: number, h: number, top: Rgba, bottom: Rgba, radius = 0) {
    // Bottom colour travels un-premultiplied in params, alpha in shape.w.
    const a = bottom[3] || 1e-6;
    this.#quad(
      x,
      y,
      w,
      h,
      top,
      [enum_.gradient, bottom[0] / a, bottom[1] / a, bottom[2] / a],
      [w / 2, h / 2, Math.min(radius, w / 2, h / 2), bottom[3]],
      0,
      0,
      1,
      1,
      1,
    );
  }

  image(
    texture: Texture,
    x: number,
    y: number,
    w: number,
    h: number,
    uv: readonly [number, number, number, number],
    tint: Rgba,
    radius = 0,
    desaturate = 0,
    darken = 0,
  ) {
    if (tint[3] <= 0) return;
    if (this.#image !== texture) {
      if (this.#image) this.flush();
      this.#image = texture;
    }
    this.#quad(
      x,
      y,
      w,
      h,
      tint,
      [enum_.image, desaturate, darken, 0],
      [w / 2, h / 2, Math.min(radius, w / 2, h / 2), 0],
      uv[0],
      uv[1],
      uv[2],
      uv[3],
      1,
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
    this.#quad(
      x0,
      y0,
      x1 - x0,
      y1 - y0,
      color,
      [enum_.glyph, font.index, pxRange, weight],
      [0, 0, 0, 0],
      uv[0] ?? 0,
      uv[1] ?? 0,
      uv[2] ?? 0,
      uv[3] ?? 0,
      1,
    );
  }

  /** A soft elliptical glow centred on (cx, cy). falloff ≈ 2–6; pulse 0..1. */
  glow(cx: number, cy: number, rx: number, ry: number, color: Rgba, falloff = 3, pulse = 0, phase = 0, linear = false) {
    if (color[3] <= 0) return;
    this.#quad(
      cx - rx,
      cy - ry,
      rx * 2,
      ry * 2,
      color,
      [enum_.glow, phase, Number(linear), 0],
      [rx, ry, falloff, pulse],
      0,
      0,
      1,
      1,
      1,
    );
  }

  /** A capsule from (x1,y1) to (x2,y2). dash > 0 draws marching dashes. */
  line(x1: number, y1: number, x2: number, y2: number, width: number, color: Rgba, dash = 0, speed = 0) {
    if (color[3] <= 0) return;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1e-3;
    const ux = dx / len;
    const uy = dy / len;
    const hw = width / 2 + 1;
    const hx = len / 2;
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    // Oriented quad: corners in (along, across) local space.
    const corners: [number, number][] = [
      [-hx - hw, -hw],
      [hx + hw, -hw],
      [-hx - hw, hw],
      [hx + hw, hw],
    ];
    this.#ensure();
    let o = this.#quads * 4 * FLOATS;
    for (const [lx, ly] of corners) {
      const px = cx + ux * lx - uy * ly;
      const py = cy + uy * lx + ux * ly;
      o = this.#vertex(o, px, py, 0, 0, color, [enum_.line, speed, 0, 0], [hx, width / 2, dash, 0], lx, ly);
    }
    this.#quads++;
  }

  flush() {
    if (this.#quads === 0) return;
    const gl = this.#gl;
    const p = this.#program;
    gl.useProgram(p.handle);
    gl.uniform2f(p.uniform.u_viewport ?? null, this.#viewport[0], this.#viewport[1]);
    gl.uniform1f(p.uniform.u_time ?? null, this.#time);
    if (this.#light) gl.uniform4f(p.uniform.u_light ?? null, ...this.#light);
    this.#light = undefined;
    gl.uniform1i(p.uniform.u_image ?? null, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.#image?.handle ?? null);
    this.#fonts.forEach((font, i) => {
      gl.uniform1i(p.uniform[`u_font${i}`] ?? null, i + 1);
      gl.activeTexture(gl.TEXTURE0 + i + 1);
      gl.bindTexture(gl.TEXTURE_2D, font.texture.handle as WebGLTexture);
    });
    gl.activeTexture(gl.TEXTURE0);

    this.#applyClip();
    const source = this.#vertices(this.#quads * 4 * FLOATS);
    // Private VAOs retain indices and attribute bindings across repeated single-batch frames.
    if (!this.#arrays || this.#vertexSource !== source) {
      if (!this.#arrays) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.#ibo);
      const stride = FLOATS * 4;
      const attr = (name: string, size: number, offset: number) => {
        const loc = p.attrib[name];
        if (loc === undefined || loc < 0) return;
        gl.enableVertexAttribArray(loc);
        this.#instancing?.vertexAttribDivisorANGLE(loc, 0);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset * 4);
      };
      attr('a_pos', 2, 0);
      attr('a_uv', 2, 2);
      attr('a_color', 4, 4);
      attr('a_params', 4, 8);
      attr('a_shape', 4, 12);
      attr('a_local', 2, 16);
      this.#vertexSource = source;
    }
    gl.drawElements(gl.TRIANGLES, this.#quads * 6, gl.UNSIGNED_SHORT, 0);
    this.submittedQuads += this.#quads;
    this.drawCalls++;
    this.#quads = 0;
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  #applyClip() {
    const gl = this.#gl;
    if (this.#clip) {
      const [x, y, w, h] = this.#clip;
      gl.enable(gl.SCISSOR_TEST);
      const sx = this.#physical[0] / this.#viewport[0],
        sy = this.#physical[1] / this.#viewport[1];
      const left = Math.floor(x * sx),
        bottom = Math.floor(this.#physical[1] - (y + h) * sy);
      gl.scissor(
        left,
        bottom,
        Math.max(0, Math.ceil((x + w) * sx) - left),
        Math.max(0, Math.ceil(this.#physical[1] - y * sy) - bottom),
      );
    } else {
      gl.disable(gl.SCISSOR_TEST);
    }
  }

  #vertices(length: number) {
    const gl = this.#gl;
    const index = this.#batchIndex++;
    let entry = this.#scope.batches.get(index);
    if (entry && entry.words.length !== length) {
      this.#releaseRetained(this.#scope, index, entry);
      entry = undefined;
    }
    // Protected capacity belongs to this viewport's reusable subset. Stream its
    // overflow directly; never scan that subset again for each small batch.
    if (!entry && length * 4 <= RETAINED_BYTES - this.#scope.bytes) {
      while (this.#retainedBytes + length * 4 > RETAINED_BYTES) {
        const scope = this.#oldest;
        if (!scope || scope === this.#scope) break;
        const next = (scope.eviction ??= scope.batches.entries()).next();
        if (next.done) break;
        const [oldIndex, old] = next.value;
        this.#releaseRetained(scope, oldIndex, old);
        if (!scope.batches.size) this.#removeScope(scope);
      }
      const buffer = this.#retainedBytes + length * 4 <= RETAINED_BYTES ? gl.createBuffer() : null;
      if (buffer) {
        entry = { buffer, words: this.#words.slice(0, length) };
        this.#scope.batches.set(index, entry);
        this.#scope.bytes += entry.words.byteLength;
        this.#retainedBytes += entry.words.byteLength;
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.#data.subarray(0, length), gl.STREAM_DRAW);
        return buffer;
      }
    }
    if (!entry) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.#vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.#data.subarray(0, length), gl.STREAM_DRAW);
      return this.#vbo;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, entry.buffer);
    const previous = entry.words,
      current = this.#words;
    let first = 0;
    while (first < length && previous[first] === current[first]) first++;
    if (first === length) return entry.buffer;
    let last = length - 1;
    while (last > first && previous[last] === current[last]) last--;
    if (isWebGL2(gl)) gl.bufferSubData(gl.ARRAY_BUFFER, first * 4, this.#data, first, last - first + 1);
    else gl.bufferSubData(gl.ARRAY_BUFFER, first * 4, this.#data.subarray(first, last + 1));
    entry.words.set(this.#words.subarray(first, last + 1), first);
    return entry.buffer;
  }

  #unlinkScope(scope: RetainedScope) {
    if (scope.previous) scope.previous.next = scope.next;
    else this.#oldest = scope.next;
    if (scope.next) scope.next.previous = scope.previous;
    else this.#newest = scope.previous;
    scope.previous = scope.next = undefined;
  }

  #recent(scope: RetainedScope) {
    if (scope === this.#newest) return;
    if (scope.previous || scope.next || scope === this.#oldest) this.#unlinkScope(scope);
    scope.previous = this.#newest;
    if (this.#newest) this.#newest.next = scope;
    else this.#oldest = scope;
    this.#newest = scope;
  }

  #removeScope(scope: RetainedScope) {
    this.#unlinkScope(scope);
    this.#retained.delete(scope.key);
    scope.eviction = undefined;
  }

  #releaseRetained(scope: RetainedScope, index: number, entry: RetainedBatch) {
    this.#gl.deleteBuffer(entry.buffer);
    scope.bytes -= entry.words.byteLength;
    this.#retainedBytes -= entry.words.byteLength;
    scope.batches.delete(index);
  }

  #ensure() {
    if (this.#quads >= MAX_QUADS) this.flush();
  }

  #quad(
    x: number,
    y: number,
    w: number,
    h: number,
    color: Rgba,
    params: readonly [number, number, number, number],
    shape: readonly [number, number, number, number],
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    pad: number,
  ) {
    this.#ensure();
    // Pad by a pixel so SDF anti-aliasing isn't clipped by the quad edge.
    const p = params[0] === enum_.glyph || params[0] === enum_.image ? 0 : pad;
    const hw = w / 2 + p;
    const hh = h / 2 + p;
    const cx = x + w / 2;
    const cy = y + h / 2;
    let o = this.#quads * 4 * FLOATS;
    o = this.#vertex(o, cx - hw, cy - hh, u0, v0, color, params, shape, -hw, -hh);
    o = this.#vertex(o, cx + hw, cy - hh, u1, v0, color, params, shape, hw, -hh);
    o = this.#vertex(o, cx - hw, cy + hh, u0, v1, color, params, shape, -hw, hh);
    this.#vertex(o, cx + hw, cy + hh, u1, v1, color, params, shape, hw, hh);
    this.#quads++;
  }

  #vertex(
    o: number,
    x: number,
    y: number,
    u: number,
    v: number,
    c: Rgba,
    params: readonly [number, number, number, number],
    shape: readonly [number, number, number, number],
    lx: number,
    ly: number,
  ): number {
    const d = this.#data;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = u;
    d[o + 3] = v;
    d[o + 4] = c[0];
    d[o + 5] = c[1];
    d[o + 6] = c[2];
    d[o + 7] = c[3];
    d[o + 8] = params[0];
    d[o + 9] = params[1];
    d[o + 10] = params[2];
    d[o + 11] = params[3];
    d[o + 12] = shape[0];
    d[o + 13] = shape[1];
    d[o + 14] = shape[2];
    d[o + 15] = shape[3];
    d[o + 16] = lx;
    d[o + 17] = ly;
    return o + FLOATS;
  }
}
