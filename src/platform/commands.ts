import { present } from '../present.ts';
import type { AnimatedValueBinding, AnimatedValueCommand } from '../runtime/motion/values.ts';
import type { TimelineCommand } from '../motion/timeline.ts';
import { copyLayerAnimation, copyTimelineCommand, copyValueCommand } from './timeline-command.ts';
import type { Font } from '../gfx/font.ts';
import type {
  LayerAnimation,
  StateBlendTag,
  ContentPatch,
  LayerProperties,
  Recording,
  RectRun,
  RenderContext,
  Rgba,
  TextureResource,
} from './contracts.ts';

import { DRAW_COMMAND_STRIDE, DrawOp, textured, checkTextRun, checkTextFragment, patchCode } from './draw-ops.ts';
import type { Treatments } from '../runtime/treatments.ts';
import { LayerCache } from './layer-cache.ts';
export { DRAW_COMMAND_STRIDE, DRAW_COMMAND_VERSION, DrawOp } from './draw-ops.ts';

export function blendable(op: number) {
  return (
    op === DrawOp.Rect ||
    op === DrawOp.Ring ||
    op === DrawOp.Image ||
    op === DrawOp.Glyph ||
    op === DrawOp.Glow ||
    op === DrawOp.TextRun
  );
}
export const blendCodes = { hover: 1, press: 2, focus: 3 } as const;
export const patchCodes = {
  radius: 1,
  background: 2,
  color: 3,
  borderColor: 4,
  focusRing: 5,
  tint: 6,
  mix: 7,
  fill: 8,
  progressBar: 9,
  progressRing: 10,
  glowPulse: 11,
  dashOffset: 12,
} as const;
export interface CommandRendererOptions {
  /** Select 2 only when the consumer can retain and decode layer records. Default: 1. */
  version?: 1 | 2;
  /** Accept retained layer animation transactions on a version 2 surface. A consumer that moves layers, but
   * cannot change what is drawn in them, takes 'layers'. */
  motion?: boolean | 'layers';
  /** Accept node-owned interaction tags alongside layer animations. */
  blends?: boolean;
  /** Opt into recurring layer effects and shader phase patches with motion. */
  decorations?: boolean;
  /** Opt into ordered timeline sidecars. Requires version 2 and a host playback clock. */
  timelines?: boolean;
  /** Enable treated shape payloads only for a version 2 consumer supporting surface version 1. */
  surfaceTreatments?: boolean;
  /** Write inner glows and backdrops, which need surface treatments and a consumer that draws them. */
  effects?: boolean;
  /** A version 2 host that accepts immediate scalar commands and per-frame bindings. */
  values?: (commands: AnimatedValueCommand[]) => void;
  /** Version 2 consumer with the round-capped arc extension. */
  arcs?: boolean;
  /** Draw version 2 with native text version 2. */
  textSpans?: boolean;
}

export interface DrawFrame {
  version: 1 | 2;
  width: number;
  height: number;
  physicalWidth: number;
  physicalHeight: number;
  time: number;
  /** Borrowed until the next begin(). A retaining renderer must copy. */
  commands: Float32Array;
  resources: readonly TextureResource[];
  /** Immutable commands to apply once at this submission's time, never on redraw. */
  timelines?: readonly TimelineCommand[];
  animations?: readonly LayerAnimation[];
  /** Replace all bindings on submission. Omission clears previous bindings. */
  bindings?: readonly AnimatedValueBinding[];
}

/** Reusable command writer. Resource handles remain in a separate root-local table. */
export class CommandRenderer implements RenderContext {
  #data = new Float32Array(DRAW_COMMAND_STRIDE * 256);
  #length = 0;
  #previous = new Float32Array(0);
  #previousLength = 0;
  #previousResources: TextureResource[] = [];
  #generation = 0;
  readonly recording: Recording;
  #resources: TextureResource[] = [];
  #ids = new Map<TextureResource, number>();
  #open = false;
  protected destroyed = false;
  drawCalls = 0;
  submittedQuads = 0;
  #frame: Omit<DrawFrame, 'commands' | 'resources'> = {
    version: 1,
    width: 0,
    height: 0,
    physicalWidth: 0,
    physicalHeight: 0,
    time: 0,
  };
  readonly submit: (frame: DrawFrame) => void;
  readonly #layers?: LayerCache;
  #animations: LayerAnimation[] = [];
  #blend?: StateBlendTag;
  readonly blend?: RenderContext['blend'];
  #patch?: { code: number; model: number };
  readonly beginLoop?: RenderContext['beginLoop'];
  readonly animate?: (change: LayerAnimation) => void;
  readonly patch?: (kind: ContentPatch, model?: number) => void;
  #timelines: TimelineCommand[] = [];
  #bindings: AnimatedValueBinding[] = [];
  readonly bind?: (binding: AnimatedValueBinding) => void;
  readonly arc?: RenderContext['arc'];
  readonly animatedValues?: (commands: AnimatedValueCommand[]) => void;
  readonly timeline?: (command: TimelineCommand) => void;
  readonly surface?: RenderContext['surface'];
  readonly innerGlow?: RenderContext['innerGlow'];
  readonly backdrop?: RenderContext['backdrop'];
  readonly openLayer?: (id: number, layer: LayerProperties) => void;
  readonly closeLayer?: (omitIfEmpty?: boolean) => boolean;
  readonly textFragment?: RenderContext['textFragment'];
  constructor(submit: (frame: DrawFrame) => void, options: CommandRendererOptions = {}) {
    if (options.version === 2) {
      const animate = (change: LayerAnimation) => {
        if (!this.#open) throw new Error('Animation outside a frame');
        this.#animations.push(copyLayerAnimation(change));
      };
      if (options.motion) {
        this.animate = animate;
        if (options.blends)
          this.blend = (tag) => {
            if (
              !this.#open ||
              this.#blend ||
              !Object.hasOwn(blendCodes, tag.property) ||
              !Number.isInteger(tag.node) ||
              tag.node <= 0 ||
              tag.node > 0xffffff ||
              (tag.model !== 0 && tag.model !== 1) ||
              tag.other.length !== 4 ||
              !tag.other.every((c) => Number.isFinite(Math.fround(c)))
            )
              throw new Error('Invalid state blend');
            this.#blend = { ...tag, other: [...tag.other] };
          };
        if (options.motion !== 'layers')
          this.patch = (kind, model = 0) => {
            if (!this.#open || this.#patch || !Number.isFinite(Math.fround(model)))
              throw new Error('Invalid content patch');
            this.#patch = { code: patchCodes[kind], model };
          };
      }
      const send = options.values;
      if (send) {
        this.animatedValues = (commands) => {
          if (this.destroyed) throw new Error('Render context is destroyed');
          send(commands.map(copyValueCommand));
        };
        this.bind = (binding) => {
          if (!this.#open) throw new Error('Binding outside a frame');
          this.#bindings.push({ ...binding });
        };
      }
      if (options.textSpans)
        this.textFragment = (id, fragment, x, y, scale, color, emphasis) => {
          checkTextRun(id, scale);
          checkTextFragment(2, 2, fragment + 1);
          this.#write(DrawOp.TextRun, [id, x, y, scale, ...color, ...emphasis, 2, fragment + 1]);
        };
      if (options.arcs)
        this.arc = (cx, cy, radius, width, color, [ux, uy, ex, ey]) => {
          const half = Math.atan2(ey, ex);
          const start = Math.atan2(uy, ux) - half;
          const r = radius + width / 2;
          // A plain Ring (zero shape header) reserves fields 12 and 13 for
          // clockwise start and sweep in degrees. Leave content tags untouched.
          this.#write(DrawOp.Ring, [
            cx - r,
            cy - r,
            2 * r,
            2 * r,
            ...color,
            r,
            width,
            0,
            (start * 180) / Math.PI,
            (half * 360) / Math.PI,
          ]);
        };
      if (options.timelines)
        this.timeline = (command) => {
          if (!this.#open) throw new Error('Timeline command outside a frame');
          this.#timelines.push(copyTimelineCommand(command));
        };
      if (options.surfaceTreatments === true) {
        // Preserve all ordinary fields. Use the reserved tail starting at
        // float 11 (rect/ring) or 14 (the others), including symmetric padding.
        const tail = ({ flags, radii, overhang }: Treatments) => [
          flags,
          ...radii,
          Math.max(overhang.left, overhang.right),
          Math.max(overhang.top, overhang.bottom),
        ];
        if (options.effects) {
          this.innerGlow = (x, y, w, h, color, treatment, light, edgeFade) => {
            if (color[3] > 0)
              this.#write(DrawOp.InnerGlow, [x, y, w, h, ...color, ...light, edgeFade, ...tail(treatment)]);
          };
          this.backdrop = (x, y, w, h, treatment, sigma, opacity) => {
            this.#write(DrawOp.Backdrop, [x, y, w, h, 0, 0, 0, opacity, sigma, 0, 0, 0, 0, ...tail(treatment)]);
          };
        }
        this.surface = (x, y, w, h, top, bottom, treatment, stroke) => {
          const shape = tail(treatment);
          if (stroke > 0) this.#write(DrawOp.Ring, [x, y, w, h, ...top, 0, stroke, ...shape]);
          else if (top === bottom) this.#write(DrawOp.Rect, [x, y, w, h, ...top, 0, 0, ...shape]);
          else this.#write(DrawOp.Gradient, [x, y, w, h, ...top, ...bottom, 0, ...shape]);
        };
      }
      const layers = (this.#layers = new LayerCache());
      const openLayer = (id: number, p: LayerProperties) => {
        if (!this.#open) throw new Error('Draw outside a frame');
        const values = [
          id,
          p.x,
          p.y,
          p.w,
          p.h,
          p.anchorX,
          p.anchorY,
          p.opacity,
          p.translateX,
          p.translateY,
          p.scaleX,
          p.scaleY,
          p.rotation,
          p.cornerRadius,
          p.clip ? 1 : 0,
        ];
        if (!values.every((value) => Number.isFinite(Math.fround(value)))) throw new Error('Non-finite layer property');
        layers.open(id, this.#length);
        this.#write(DrawOp.LayerOpen, values);
      };
      this.openLayer = openLayer;
      if (options.motion && options.decorations)
        this.beginLoop = (id, placement, signature, create) => {
          openLayer(id, placement);
          if (layers.startLoop(id, signature)) animate(create());
        };
      this.closeLayer = (omitIfEmpty = false) => {
        if (!this.#open) throw new Error('Draw outside a frame');
        const reuse = layers.close(this.#data, this.#resources, this.#length, omitIfEmpty);
        if (typeof reuse === 'number') {
          this.#length = reuse;
          return false;
        }
        this.#write(DrawOp.LayerClose, []);
        return reuse;
      };
    }
    this.submit = submit;
    const renderer = this;
    this.recording = {
      get position() {
        return renderer.#length;
      },
      get frame() {
        return renderer.#generation;
      },
      replay: (start, end) => this.#replay(start, end, 0, 0),
      replayMoved: (start, end, dx, dy, fixed) => this.#replay(start, end, dx, dy, fixed),
    };
  }
  begin(width: number, height: number, time: number, physicalWidth = width, physicalHeight = height) {
    if (this.destroyed || this.#open) throw new Error('Render context is destroyed or already in a frame');
    this.#open = true;
    this.#generation++;
    this.#previousLength = this.#length;
    this.#previousResources = this.#resources;
    [this.#previous, this.#data] = [
      this.#data,
      this.#previous.length ? this.#previous : new Float32Array(this.#data.length),
    ];
    this.#length = 0;
    this.#resources = [];
    this.#ids.clear();
    this.drawCalls = this.submittedQuads = 0;
    this.#frame = { version: this.#layers ? 2 : 1, width, height, physicalWidth, physicalHeight, time };
  }
  #write(op: number, values: readonly number[]) {
    if (!this.#open) throw new Error('Draw outside a frame');
    const end = this.#length + DRAW_COMMAND_STRIDE;
    this.#reserve(end);
    this.#data.fill(0, this.#length, end);
    this.#data[this.#length] = op;
    this.#data.set(values, this.#length + 1);
    if (this.#patch) {
      this.#data[this.#length + 22] = this.#patch.code * 8;
      this.#data[this.#length + 23] = this.#patch.model;
      this.#patch = undefined;
    }
    if (this.#blend) {
      const { node, property, model, other } = this.#blend;
      if (values.length > 16 || !blendable(op)) throw new Error('Incompatible state blend');
      this.#data.set(other, this.#length + 17);
      this.#data[this.#length + 21] = node;
      // A patch owns the model slot. Pack the endpoint into the
      // remaining bit below its code only in that case.
      const patch = this.#data[this.#length + 22];
      if (patch) this.#data[this.#length + 22] = patch + blendCodes[property] + 4 * model;
      else {
        this.#data[this.#length + 22] = blendCodes[property];
        this.#data[this.#length + 23] = model;
      }
      this.#blend = undefined;
    }
    this.#length = end;
    if (op !== DrawOp.Clip && op !== DrawOp.LayerOpen && op !== DrawOp.LayerClose) this.submittedQuads++;
  }
  /** Copying from the last recording is over when a frame is submitted, so its buffer is free. */
  readonly #scratch = () => {
    if (this.#previous.length < this.#length) this.#previous = new Float32Array(this.#data.length);
    return this.#previous;
  };
  #reserve(end: number) {
    if (end <= this.#data.length) return;
    const next = new Float32Array(Math.max(end, this.#data.length * 2));
    next.set(this.#data.subarray(0, this.#length));
    this.#data = next;
  }

  #replay(start: number, end: number, dx: number, dy: number, fixed?: readonly [number, number, number, number]) {
    if (
      !this.#open ||
      this.#blend ||
      this.#patch ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end > this.#previousLength ||
      start % DRAW_COMMAND_STRIDE ||
      end % DRAW_COMMAND_STRIDE ||
      !Number.isFinite(dx) ||
      !Number.isFinite(dy)
    )
      return false;
    if (this.#layers && !this.#layers.canReplay(this.#previous, start, end, dx !== 0 || dy !== 0)) return false;
    const limit = this.#length + end - start;
    this.#reserve(limit);
    const data = this.#data;
    data.set(this.#previous.subarray(start, end), this.#length);
    for (let at = this.#length; at < limit; at += DRAW_COMMAND_STRIDE) {
      const op = data[at] ?? 0;
      if (op === DrawOp.LayerOpen) this.#layers?.open(data[at + 1] ?? 0, at);
      else if (op === DrawOp.LayerClose) this.#layers?.close(data, this.#resources, at, false, true);
      if (op !== DrawOp.Clip && op !== DrawOp.LayerOpen && op !== DrawOp.LayerClose) this.submittedQuads++;
      if (textured(op)) {
        // The same resource can occupy a different slot after a partial repaint.
        data[at + 13] = this.#resource(present(this.#previousResources[data[at + 13] ?? -1], 'recorded texture'));
      }
      if (!dx && !dy) continue;
      if (op === DrawOp.Clip && (!data[at + 1] || fixed?.every((value, i) => Math.fround(value) === data[at + 2 + i])))
        continue;
      // Clip state and native run IDs precede the origin and must never move.
      const x = at + (op === DrawOp.Clip || op === DrawOp.TextRun ? 2 : 1);
      data[x] = (data[x] ?? 0) + dx;
      data[x + 1] = (data[x + 1] ?? 0) + dy;
      // A progress ring stores its radius and segment index instead of a second endpoint.
      if (op === DrawOp.Line && patchCode(data, at) !== patchCodes.progressRing) {
        data[x + 2] = (data[x + 2] ?? 0) + dx;
        data[x + 3] = (data[x + 3] ?? 0) + dy;
      }
    }
    this.#length = limit;
    return true;
  }

  #resource(texture: TextureResource) {
    let id = this.#ids.get(texture);
    if (id === undefined) {
      id = this.#resources.length;
      this.#resources.push(texture);
      this.#ids.set(texture, id);
    }
    return id;
  }
  end() {
    if (!this.#open) return;
    this.#open = false;
    const bindings = this.#bindings;
    if (bindings.length) this.#bindings = [];
    const animations = this.#animations;
    if (animations.length) this.#animations = [];
    const timelines = this.#timelines;
    if (timelines.length) this.#timelines = [];
    try {
      if (this.#blend) throw new Error('Dangling state blend');
      if (this.#patch) throw new Error('Dangling content patch');
      const full = this.#data.subarray(0, this.#length);
      const commands = this.#layers?.submit(full, this.#resources, this.#scratch) ?? full;
      const frame: DrawFrame = { ...this.#frame, commands, resources: this.#resources };
      if (animations.length) frame.animations = animations;
      if (timelines.length) frame.timelines = timelines;
      if (bindings.length) frame.bindings = bindings;
      this.submit(frame);
    } catch (error) {
      this.#blend = undefined;
      this.#patch = undefined;
      this.#layers?.clear();
      this.#length = 0;
      this.#generation++;
      throw error;
    }
    this.drawCalls = this.#length ? 1 : 0;
  }
  dispose() {
    this.destroyed = true;
    this.#animations = [];
    this.#blend = undefined;
    this.#patch = undefined;
    this.#bindings = [];
    this.#timelines = [];
    this.#layers?.clear();
    this.#previousResources = [];
    this.#previous = new Float32Array(0);
    this.#length = this.#previousLength = 0;
    this.#open = false;
    this.#resources = [];
    this.#ids.clear();
    this.#data = new Float32Array(0);
  }
  setClip(rect: [number, number, number, number] | undefined) {
    this.#write(DrawOp.Clip, rect ? [1, ...rect] : [0]);
  }
  rects(run: RectRun) {
    if (this.#blend || this.#patch) return rectsOneByOne(this, run);
    if (!this.#open) throw new Error('Draw outside a frame');
    // Reserve once for the run. Write packed records without per-rectangle arrays.
    const needed = this.#length + run.count * DRAW_COMMAND_STRIDE;
    this.#reserve(needed);
    const data = this.#data;
    data.fill(0, this.#length, needed);
    eachRect(run, (x, y, w, h, c, radius) => {
      const at = this.#length;
      data[at] = DrawOp.Rect;
      data[at + 1] = x;
      data[at + 2] = y;
      data[at + 3] = w;
      data[at + 4] = h;
      data.set(c, at + 5);
      data[at + 9] = radius;
      this.#length += DRAW_COMMAND_STRIDE;
      this.submittedQuads++;
    });
  }
  rect(x: number, y: number, w: number, h: number, c: Rgba, radius = 0) {
    this.#write(DrawOp.Rect, [x, y, w, h, ...c, radius]);
  }
  ring(x: number, y: number, w: number, h: number, c: Rgba, radius: number, width: number) {
    this.#write(DrawOp.Ring, [x, y, w, h, ...c, radius, width]);
  }
  gradient(x: number, y: number, w: number, h: number, top: Rgba, bottom: Rgba, radius = 0) {
    this.#write(DrawOp.Gradient, [x, y, w, h, ...top, ...bottom, radius]);
  }
  image(
    texture: TextureResource,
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
    this.#write(DrawOp.Image, [
      x,
      y,
      w,
      h,
      ...tint,
      ...uv,
      this.#resource(texture),
      radius,
      desaturate,
      texture.mask ? -1 : darken,
    ]);
  }
  textRun(id: number, x: number, y: number, scale: number, color: Rgba, emphasis: Rgba) {
    checkTextRun(id, scale);
    this.#write(DrawOp.TextRun, [id, x, y, scale, ...color, ...emphasis]);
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
    this.#write(DrawOp.Glyph, [
      x0,
      y0,
      x1 - x0,
      y1 - y0,
      ...color,
      ...uv,
      this.#resource(font.texture),
      pxRange,
      weight,
    ]);
  }
  glow(cx: number, cy: number, rx: number, ry: number, color: Rgba, falloff = 3, pulse = 0, phase = 0, linear = false) {
    this.#write(DrawOp.Glow, [cx, cy, rx, ry, ...color, falloff, pulse, phase, Number(linear)]);
  }
  line(x1: number, y1: number, x2: number, y2: number, width: number, color: Rgba, dash = 0, speed = 0) {
    this.#write(DrawOp.Line, [x1, y1, x2, y2, ...color, width, dash, speed]);
  }
}

/** Headless acquisition backend: captures the actual commands, without drawing pixels. */
export class RecordingRenderer extends CommandRenderer {
  frame: DrawFrame = {
    version: 1,
    width: 0,
    height: 0,
    physicalWidth: 0,
    physicalHeight: 0,
    time: 0,
    commands: new Float32Array(),
    resources: [],
  };
  readonly valueCommands: AnimatedValueCommand[] = [];
  declare destroyed: boolean;
  constructor(options: CommandRendererOptions & { recordValues?: boolean } = {}) {
    super(
      (frame) => {
        this.frame = { ...frame, commands: frame.commands.slice(), resources: [...frame.resources] };
      },
      options.recordValues && !options.values
        ? { ...options, values: (batch) => this.valueCommands.push(...batch) }
        : options,
    );
  }
  override dispose() {
    super.dispose();
    this.valueCommands.length = 0;
    this.frame = {
      ...this.frame,
      commands: new Float32Array(),
      resources: [],
      animations: undefined,
      timelines: undefined,
      bindings: undefined,
    };
  }
}

/** A RectRun as one `rect` call per rectangle that shows, for contexts without `rects`. */
export function rectsOneByOne(context: Pick<RenderContext, 'rect'>, run: RectRun) {
  eachRect(run, context.rect.bind(context));
}
export function eachRect(
  run: RectRun,
  draw: (x: number, y: number, w: number, h: number, c: Rgba, radius: number) => void,
) {
  const { x, y, width, height, colorIndex, colors, count, originX, originY, scale, right, bottom, radius } = run;
  const cut = radius === 0;
  const snap = cut && run.pixelSnap;
  const m = run.snapTransform;
  const sx = m?.[0] ?? 1,
    sy = m?.[1] ?? 1;
  const dx = m?.[2] ?? 0,
    dy = m?.[3] ?? 0;
  const horizontal = snap && snapAxis(originX, right, scale, sx, dx);
  const vertical = snap && snapAxis(originY, bottom, scale, sy, dy);
  for (let i = 0; i < count; i++) {
    // Borrowed columns can be shorter than the count. A missing cell is not finite and skips its rectangle.
    const c = colors[colorIndex[i] ?? -1];
    if (c === undefined) continue;
    const x0 = x[i] ?? NaN,
      y0 = y[i] ?? NaN;
    const r0 = x0 + (width[i] ?? NaN);
    const b0 = y0 + (height[i] ?? NaN);
    if (
      !Number.isFinite(r0) ||
      !Number.isFinite(b0) ||
      !Number.isFinite(x0) ||
      !Number.isFinite(y0) ||
      r0 <= 0 ||
      b0 <= 0 ||
      x0 >= right ||
      y0 >= bottom ||
      r0 <= x0 ||
      b0 <= y0
    )
      continue;
    const l = cut ? Math.max(x0, 0) : x0;
    const t = cut ? Math.max(y0, 0) : y0;
    const r = cut ? Math.min(r0, right) : r0;
    const b = cut ? Math.min(b0, bottom) : b0;
    if (horizontal && vertical) {
      const left = horizontal.start(l),
        top = vertical.start(t);
      const w = horizontal.end(r, left) - left,
        h = vertical.end(b, top) - top;
      draw((left - dx) / sx, (top - dy) / sy, w / sx, h / sy, c, radius);
      continue;
    }
    draw(originX + l * scale, originY + t * scale, (r - l) * scale, (b - t) * scale, c, radius);
  }
}

// Round opposite edges on the surface so adjacent fills share an edge.
// Keep the integer interior unless even one pixel cannot fit in the box.
function snapAxis(origin: number, extent: number, scale: number, factor: number, offset: number) {
  const base = origin * factor + offset;
  const step = scale * factor;
  const limit = base + extent * step;
  const fits = Math.floor(limit) > Math.ceil(base);
  const min = fits ? Math.ceil(base) : base;
  const max = fits ? Math.floor(limit) : limit;
  return {
    start: (x: number) => Math.max(min, Math.min(Math.round(base + x * step), max - 1)),
    end: (x: number, start: number) => Math.min(max, Math.max(start + 1, Math.round(base + x * step))),
  };
}
