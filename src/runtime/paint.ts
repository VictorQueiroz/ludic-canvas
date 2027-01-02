import { spanMarks } from './text-spans.ts';
import { present as known } from '../present.ts';
import { HostedValues } from './motion/hosted-values.ts';
import { SurfaceJournal } from './presence/surface.ts';
import { copyRows, rectBatchProps, rememberRects } from './presence/content.ts';
import { selectedBreakWidth } from './selection-break.ts';
import { resolveTreatments, roundedBox } from './treatments.ts';
import type { PlatformMotion } from './types.ts';
// The painter: walks the host tree after layout and turns it into batched
// draw calls. It also owns per-node animation (transitions, enter, hover and
// press blending) so React never re-renders for motion.

import { intersect, layerBounds, layerTransform, unproject, type LayerTransform } from '../platform/layer-geometry.ts';
import { placeExit, samePaintedLayer, type LayerSpace, type PaintedLayer, type Origin } from './presence/origin.ts';
import { rectsOneByOne } from '../platform/commands.ts';
import type { RectBatchProps } from './types.ts';
import type { RectRun, RenderContext, Rgba, ImageProvider, NativeTextRun } from '../platform/contracts.ts';
import { parseColor } from '../platform/color.ts';
import { rememberPaint, reusablePaint } from './reusable-paint.ts';
import { geometry, showThumb, needsThumbPaint, restLeft, type ScrollThumb } from './scroll-thumb.ts';
import type { FontBook, ShapedText, TextStyle } from '../gfx/font.ts';
import { HostNode, type Box } from './nodes.ts';
import { horizontal, viewportOf } from './scroll-axis.ts';
import type { ImageStyleProp, TextStyleProp, ViewStyle } from './types.ts';
import { canLoop, openEffect, breatheSpec, glowSpec, dashSpec } from './motion/decorations.ts';
import { breatheFactor, loopTime, pulsePhase } from './motion/effects.ts';
import { drawProgressBar, drawProgressRing } from './progress.ts';
import type { AnimatedNode } from './motion/animated-value.ts';
import { present, transformChannels } from './presence/motion.ts';
import { evictedRow } from '../virtual/row-motion.ts';
import { layoutOffset } from './presence/move.ts';
import { PaintCache } from './paint-cache.ts';
import { emptyRenderer } from './empty-renderer.ts';

const mixColor = (a: Rgba, b: Rgba, t: number): Rgba => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
  a[3] + (b[3] - a[3]) * t,
];
const inked = new WeakMap<ShapedText, readonly [x0: number, y0: number, x1: number, y1: number]>();
/**
 * Everything a shaped text can draw, in layout pixels. Its measured width is not enough: lines
 * may be aligned within a wider box, and negative spacing can run glyphs back past their start.
 */
function ink(shaped: ShapedText) {
  let bounds = inked.get(shaped);
  if (!bounds) {
    let [x0, y0, x1, y1] = [0, 0, shaped.width, shaped.height];
    const add = (left: number, top: number, right: number, bottom: number) => {
      x0 = Math.min(x0, left, right);
      y0 = Math.min(y0, top);
      x1 = Math.max(x1, left, right);
      y1 = Math.max(y1, bottom);
    };
    for (const glyph of shaped.glyphs) add(glyph.x0, glyph.y0, glyph.x1, glyph.y1);
    for (const run of shaped.runs ?? []) add(run.x0, 0, run.x1, 0);
    for (const cell of shaped.selection.cells) add(cell.x0, 0, cell.x1, 0);
    for (const line of shaped.selection.lines) add(line.x, line.y, line.x + line.width, line.y + line.height);
    bounds = [x0, y0, x1, y1];
    inked.set(shaped, bounds);
  }
  return bounds;
}
/** Where native lines can be: aligned ones may start anywhere in their box, or before it when wider. */
const lineReach = (align: TextStyleProp['textAlign'], lines: number, box: number) =>
  align === 'center' || align === 'right'
    ? ([Math.min(0, box - lines), Math.max(lines, box)] as const)
    : ([0, lines] as const);
/** How far native glyphs, which report no bounds, can reach outside their lines. */
const spill = ({ size, tracking = 0 }: TextStyle, characters: number) =>
  size * (1 + Math.max(0, -tracking) * characters);
/** An optional authored number, or zero when it is missing or not finite. */
const finite = (value: number | undefined) => (value !== undefined && Number.isFinite(value) ? value : 0);
const isColor = (channels: readonly number[]): channels is Rgba => channels.length === 4;
import { defaultMotion } from '../motion/spec.ts';
import {
  animationScale,
  motionDefaults,
  resolveSpec,
  transitionFor,
  transitionAnimates,
  type AnimatableProperty,
  type Transition,
} from './motion/transition-spec.ts';
import type { ScrollRun } from './motion/hosted-scrolls.ts';
import { blendSpec, type StateBlend } from './motion/state-blend.ts';
import { retarget, settledTween, sampleTween, type Tween } from './motion/channel.ts';

type StatePaint = (key: 'background' | 'borderColor' | 'color' | 'tint', c: Rgba, alpha?: number) => Rgba;
export interface PaintFrame {
  scrolls?: import('./motion/hosted-scrolls.ts').HostedScrolls | undefined;
  transitions?: import('./motion/hosted-transitions.ts').HostedTransitions | undefined;
  /** Differential checks only: preserve scissors but submit every primitive. */
  disableCulling?: boolean;
  blends?: import('./motion/hosted-blends.ts').HostedBlends;
  batch: RenderContext;
  textures: ImageProvider;
  fonts: FontBook;
  dpr: number;
  pixelSize?: number;
  resized?: boolean;
  now: number; // ms
  time: number; // s
  dt: number; // s
  focusRing: string;
  textColor: string;
  selectionColor?: string;
  emphasisColor: string;
  motion?: PlatformMotion;
  pointer?: readonly [number, number] | undefined;
  reducedMotion: boolean;
  nativeScrolling?: ReadonlySet<HostNode>;
}

const measureLayers: RenderContext = {
  ...emptyRenderer,
  openLayer() {},
  closeLayer() {
    return false;
  },
};

export class Painter {
  /** Interactive nodes in paint order, for hit-testing (last = topmost). */
  /** Image quads that actually drew, after loading and object-fit. */
  readonly imageBounds = new Map<HostNode, Box[]>();
  hitList: HostNode[] = [];
  visible: HostNode[] = [];
  readonly #colors = new Map<string, Rgba>();
  #color(input: string | undefined): Rgba {
    if (!input) return [0, 0, 0, 0];
    let result = this.#colors.get(input);
    if (!result) {
      result = parseColor(input);
      if (this.#colors.size >= 512) {
        const oldest = this.#colors.keys().next();
        if (!oldest.done) this.#colors.delete(oldest.value);
      }
      this.#colors.set(input, result);
    }
    return result;
  }
  #f!: PaintFrame;
  #scale = 1;
  #defaults = defaultMotion;
  #loopTime?: number;
  #decorationTime?: number;
  #configureMotion({ motion, now, reducedMotion }: PaintFrame) {
    this.#scale = motion ? animationScale(motion) : 1;
    this.#defaults = motionDefaults(motion);
    this.#loopTime = loopTime(now, this.#scale);
    this.#decorationTime = reducedMotion ? undefined : this.#loopTime;
  }
  // Only indicators reached by the most recent paint can require a fade.
  // Retain their live state so a later pointer hold can pause the timer.
  readonly #indicators: ScrollThumb[] = [];
  needsThumbPaint(now: number) {
    return this.#indicators.some((thumb) => needsThumbPaint(thumb, now));
  }
  readonly surface = new SurfaceJournal();
  #armed = false;
  readonly #cache = new PaintCache(this.surface);
  #recording = false;
  #delegate = false;
  #effect?: HostNode;
  #layer: PaintedLayer | undefined;
  walked = 0;
  /** Used by input when the host has not overridden the submitted transforms. */
  transforms: Record<number, LayerTransform> | undefined;

  canRetain(stableImages: boolean) {
    return this.#recording && this.#cache.canRetain(stableImages);
  }

  invalidateRecording() {
    this.#cache.invalidate();
  }

  /** Something painted since this was last cleared changes by itself, so the next frame differs. */
  moving = false;
  /** How long until a scroll thumb fades: zero while one does, and infinite when none will. */
  fadesIn(now: number) {
    return Math.min(...this.#indicators.map((thumb) => restLeft(thumb, now) ?? Infinity));
  }
  #markChanging() {
    this.moving = true;
    if (this.#recording) this.#cache.markChanging();
  }

  paint(root: HostNode, frame: PaintFrame, staged = false) {
    this.#configureMotion(frame);
    this.#f = frame;
    this.#indicators.length = 0;
    this.imageBounds.clear();
    this.hitList = [];
    this.visible = [];
    this.walked = 0;
    this.#surface = frame.batch !== emptyRenderer && frame.batch !== measureLayers;
    if (this.#surface) this.surface.begin(root);
    if (root.ctx.exits?.size) {
      this.#cache.invalidate();
      this.#recording = false;
      if (this.#surface) for (const exit of root.ctx.exits) exit.inMotion = false;
    } else this.#recording = this.#surface && this.#cache.begin(frame, root, this.visible, this.hitList);
    this.#node(root, 0, 0, 1, undefined, 1, true);
    if (this.#surface) frame.blends?.stage(frame.now);
    if (this.#recording) this.#cache.finish();
    if (this.#surface && !staged) this.surface.finish(true);
    this.transforms = undefined;
    if (frame.batch.openLayer)
      for (const { id, layerMatrix, scrollLayer } of this.visible) {
        if (layerMatrix) (this.transforms ??= {})[id] = layerMatrix;
        if (scrollLayer) (this.transforms ??= {})[scrollLayer.id] = scrollLayer.matrix;
      }
  }

  #measured?: HostNode[];
  /** Full stacking order for paint-only clients. Exits can cover later DOM
   * surfaces without regaining focus, hit testing or semantic ownership. */
  measure(root: HostNode, frame: PaintFrame): readonly HostNode[] {
    const batch = frame.batch.openLayer && frame.batch.closeLayer ? measureLayers : emptyRenderer;
    if (root.ctx.exits?.size) this.#measured = [];
    try {
      this.paint(root, { ...frame, batch, nativeScrolling: undefined });
      return this.#measured ?? this.visible;
    } finally {
      this.#measured = undefined;
    }
  }

  /** Replay existing mounted content into a bounded host tile; no React/Yoga root is cloned. */
  paintScrollContent(node: HostNode, frame: PaintFrame, offset: number, height: number) {
    this.#configureMotion(frame);
    this.#surface = false;
    this.#recording = false;
    this.#f = { ...frame, dt: 0, nativeScrolling: undefined };
    this.imageBounds.clear();
    this.hitList = [];
    this.visible = [];
    const clip = { x: 0, y: 0, w: node.box.w, h: height };
    frame.batch.setClip([0, 0, node.box.w * frame.dpr, height * frame.dpr]);
    // The top-level native viewport is unscaled. Its tiles paint in content
    // coordinates, unlike measurement and the surface's retained origins.
    this.#tile = {
      x: node.abs.x,
      y: node.abs.y + (node.props.scrollContent?.origin ?? 0) - node.paintedScrollY + offset,
    };
    try {
      for (const child of node.paintOrder()) this.#node(child, 0, -offset, node.paintedOpacity, clip, 1, false);
    } finally {
      this.#tile = undefined;
    }
  }

  // ── Animation ──────────────────────────────────────────────────────────────

  /** Returns the displayed value for a channel, starting a tween when the target changes. */
  #value(
    node: HostNode,
    key: AnimatableProperty | 'progressBar' | 'progressRing',
    target: (number | AnimatedNode)[],
    transition: Transition,
  ): number[] {
    // Retired nodes have lost their hook owners. Read the last presented
    // channel at its paint time, without reacquiring a binding or retargeting.
    if (node.retained) {
      const last = node.tweens.get(key);
      if (last)
        return last.spec
          ? sampleTween(last, known(node.shownOrigin, 'presented origin').now, this.#defaults).value
          : last.from;
    }
    if (!target.every((value) => typeof value === 'number')) {
      if (this.#delegate && key !== 'progressBar' && key !== 'progressRing') this.#f.transitions?.bound(node, key);
      const bound = target[0];
      const system = node.ctx.animatedValues;
      if (target.length !== 1 || typeof bound !== 'object' || !system || !bound.belongsTo(system))
        throw new Error('Expected a live animated value from this root');
      // The binding owns this change, including any pending transaction. Keep
      // its last sample as the origin of a future switch to a numeric style.
      node.transactions?.delete(key);
      const previous = node.tweens.get(key);
      const value = bound.value;
      if (previous && !previous.spec && previous.from[0] === value && previous.to[0] === value) return previous.from;
      const sample = settledTween([value], this.#f.now);
      node.tweens.set(key, sample);
      return sample.from;
    }
    if (
      this.#delegate &&
      key !== 'progressBar' &&
      key !== 'progressRing' &&
      this.#f.transitions?.channel(node, key, target, transition)
    )
      return target;
    // Eligible cells have no transitions. The walk clears this hint before
    // sampling a changed node, so its next transition can retarget normally.
    if (node.reusablePaint) return target;
    const values = node.ctx.animatedValues;
    const uniformOrigin =
      (key === 'scaleX' || key === 'scaleY') &&
      values instanceof HostedValues &&
      values.uniformOrigin(node.tweens.get(key));
    const channel = uniformOrigin ? 'scale' : key === 'progressBar' || key === 'progressRing' ? 'progress' : key;
    const pending = node.transactions?.get(key);
    node.transactions?.delete(key);
    const property =
      pending === undefined
        ? transitionFor(transition, channel)
        : (transitionFor(node.props.transition, channel) ?? pending);
    const prior = node.tweens.get(key);
    const tween = this.#target(prior, target, property);
    if (tween !== prior) node.tweens.set(key, tween);
    if (!tween.spec) return tween.from;
    const sample = sampleTween(tween, this.#f.now, this.#defaults);
    if (sample.running) this.#markChanging();
    return sample.value;
  }

  /** Most nodes rest at their target in every frame: read those without allocating. */
  #scalar(node: HostNode, key: AnimatableProperty, target: number | AnimatedNode, transition: Transition): number {
    if (typeof target === 'number' && !this.#delegate && !node.retained) {
      if (node.reusablePaint) return target;
      const tween = node.tweens.get(key);
      if (tween && !tween.spec && tween.to[0] === target && this.#scale && !node.transactions?.has(key))
        return tween.from[0] ?? NaN;
    }
    return this.#value(node, key, [target], transition)[0] ?? NaN;
  }

  // Scalar channels and independently bound multipliers must make the
  // same choice at a policy change, including settled autoreverses.
  #target(tween: Tween | undefined, target: number[], property: ReturnType<typeof transitionFor>): Tween {
    const { now, reducedMotion } = this.#f;
    if (!tween) return settledTween(target, now);
    const changed = tween.to.some((v, i) => v !== target[i]);
    if (!changed && !tween.spec) {
      if (!this.#scale && tween.from !== tween.to) tween.from = tween.to;
      return tween;
    }
    const policy = !changed && tween.spec ? tween.spec : property;
    if (!this.#scale || (reducedMotion && !(typeof policy === 'object' && policy.reducedMotion === 'keep')))
      return settledTween(target, now);
    if (!changed) return tween;
    const spec = resolveSpec(property, { defaults: this.#defaults, scale: this.#scale, reducedMotion });
    return retarget(tween, target, spec, now, this.#defaults);
  }

  #blend(node: HostNode, parentOpacity: number) {
    const enabled = !node.props.disabled;
    node.hoverT = this.#state(
      node,
      'hover',
      node.hoverT,
      node.hovered && enabled,
      !!node.props.hoverStyle,
      parentOpacity,
    );
    node.pressT = this.#state(
      node,
      'press',
      node.pressT,
      node.pressed && enabled,
      !!node.props.pressStyle,
      parentOpacity,
    );
    node.focusT = this.#state(node, 'focus', node.focusT, node.focused, true, parentOpacity);
  }

  // Sample at absolute frame time: measuring, rasterizing a tile and painting
  // the main surface may all visit this node at the same instant.
  #state(
    node: HostNode,
    property: StateBlend,
    current: number,
    on: boolean,
    paints: boolean,
    parentOpacity: number,
  ): number {
    const target = on ? 1 : 0;
    const key = `blend:${property}`;
    const { batch, blends, reducedMotion } = this.#f;
    if (
      blends &&
      batch.blend &&
      blends.prepare(
        node,
        property,
        current,
        target,
        paints && !reducedMotion && !!this.#scale && !node.tweens.has(key),
        this.#scale,
        batch,
        parentOpacity,
      )
    )
      return target;
    if (current === target && !node.tweens.has(key)) return target;
    let tween = node.tweens.get(key);
    if (!paints || !this.#scale || this.#f.reducedMotion) {
      node.tweens.delete(key);
      return target;
    }
    const now = this.#f.now;
    if (tween?.to[0] !== target) {
      tween = retarget(
        tween ?? settledTween([current], now),
        [target],
        blendSpec(property, this.#scale),
        now,
        this.#defaults,
      );
      node.tweens.set(key, tween);
    }
    const sample = sampleTween(tween, now, this.#defaults);
    if (!sample.running || tween.from[0] === target) {
      node.tweens.delete(key);
      return target;
    }
    this.#markChanging();
    return sample.value[0] ?? NaN;
  }

  // ── Traversal ──────────────────────────────────────────────────────────────

  #overlaps(clip: Box | undefined, left: number, top: number, right: number, bottom: number) {
    if (this.#f.disableCulling) return true;
    const inherited = this.#layer?.cull;
    if (!clip && !inherited) return true;
    // Scissors round outward by up to a physical pixel. The distance-field
    // renderer also pads a decoration by one command-space pixel.
    const margin = 1 / this.#f.dpr + (this.#f.pixelSize ?? 1 / this.#f.dpr);
    if (inherited && !this.#within(inherited, left, top, right, bottom, margin)) return false;
    return !clip || this.#within(clip, left, top, right, bottom, margin);
  }

  #within(clip: Box, left: number, top: number, right: number, bottom: number, margin: number) {
    return (
      left < clip.x + clip.w + margin &&
      right > clip.x - margin &&
      top < clip.y + clip.h + margin &&
      bottom > clip.y - margin
    );
  }

  #tile?: { x: number; y: number };
  #surface = false;
  #node(
    node: HostNode,
    px: number,
    py: number,
    parentOpacity: number,
    clip: Box | undefined,
    parentScale: number,
    inputEnabled: boolean,
  ) {
    if (
      this.#recording &&
      this.#cache.enter(node, {
        armed: this.#armed || !!node.props.exit,
        layer: this.#layer,
        x: px,
        y: py,
        opacity: parentOpacity,
        scale: parentScale,
        clip,
        input: inputEnabled,
      })
    )
      return;
    this.walked++;
    const armed = this.#armed;
    this.#armed = armed || !!node.props.exit;
    if (this.#surface && (this.#armed || node.phase || node.shownLayout)) this.surface.stage(node, this.#armed);
    const effect = this.#effect;
    const parent = this.#layer;
    const delegate = this.#delegate;
    try {
      this.#draw(node, px, py, parentOpacity, clip, parentScale, inputEnabled);
    } finally {
      this.#delegate = delegate;
      this.#armed = armed;
      if (this.#effect !== effect) {
        this.#effect = effect;
        this.#f.batch.closeLayer?.();
      }
      if (parent !== this.#layer) {
        const top = this.#layer;
        this.#layer = parent;
        // An exiting subtree can have an affine correction outside its own layer.
        for (let layer: LayerSpace | undefined = top; layer && layer !== parent; layer = layer.parent)
          this.#f.batch.closeLayer?.(layer === top ? top.omitIfEmpty : true);
      }
    }
    if (this.#recording) this.#cache.leave(node);
  }

  #bridge(node: HostNode, saved: Origin, clip: Box | undefined) {
    const { batch, dpr } = this.#f;
    const steps = saved.correction?.steps;
    if (!steps || !batch.openLayer || !batch.closeLayer) return false;
    const ids = (saved.wrappers ??= []);
    const missing = steps.length - ids.length;
    if (missing > 0 && (node.ctx.nextNodeId ?? 0) + missing > 0xffffff) return false;
    for (const [i, step] of steps.entries()) {
      const parent = this.#layer;
      const mask = parent && clip ? layerBounds(parent.matrix, clip) : clip;
      const props = {
        x: i ? 0 : saved.x * dpr,
        y: i ? 0 : saved.y * dpr,
        w: node.box.w * saved.scale * dpr,
        h: node.box.h * saved.scale * dpr,
        anchorX: 0,
        anchorY: 0,
        opacity: 1,
        translateX: 0,
        translateY: 0,
        ...step,
        cornerRadius: 0,
        clip: false,
      };
      // Measurements need stable local spaces but must not consume real ids.
      let id = ids[i];
      if (id === undefined) {
        if (batch === measureLayers) id = -(node.id * 2 + i);
        else {
          id = (node.ctx.nextNodeId ?? 0) + 1;
          node.ctx.nextNodeId = id;
          ids.push(id);
        }
      }
      batch.openLayer(id, props);
      this.#layer = {
        id,
        group: true,
        parent,
        units: saved.scale,
        props,
        dpr,
        cull: undefined,
        omitIfEmpty: true,
        matrix: layerTransform(props, dpr, parent?.matrix),
        clip: parent?.clip ? (mask ? intersect(parent.clip, mask) : parent.clip) : mask,
        alpha: parent?.alpha ?? 1,
        scale: parent?.scale ?? 1,
      };
      clip = undefined;
    }
    return true;
  }

  #draw(
    node: HostNode,
    px: number,
    py: number,
    parentOpacity: number,
    clip: Box | undefined,
    parentScale: number,
    inputEnabled: boolean,
  ) {
    // A keyed return inherits the interrupted model tweens. Resume them at
    // the last sampled time, before measurement or a tile can settle them.
    const phase = node.phase;
    if (phase && !phase.exit && !node.retained && phase.start === undefined && node.shownOrigin) {
      phase.start = this.#f.now;
      for (const [key, tween] of node.tweens) {
        if (!tween.spec) continue;
        const moved = key === 'moveX' || key === 'moveY';
        tween.start += phase.start - (moved && phase.moveAt !== undefined ? phase.moveAt : node.shownOrigin.now);
      }
    }
    if (node.destroyed || (node.retained && !node.shown)) return;
    if (node.exiting && evictedRow(node.props.exit)) return;
    const style = (node.props.style ?? {}) as ViewStyle & TextStyleProp & ImageStyleProp;
    if (node.hidden || style.display === 'none') {
      if (this.#surface && node.shownOrigin) this.surface.suppress(node.shownOrigin, true);
      return;
    }
    const values = node.ctx.animatedValues;
    if (this.#surface && !node.retained && values instanceof HostedValues) values.handoff(node, style, this.#f.now);
    if (node.phase?.recovery) this.#f.blends?.recover(node, this.#f.now);
    this.#delegate =
      this.#surface &&
      !!this.#f.transitions?.prepare(node, parentOpacity, parentScale, this.#f.batch !== emptyRenderer);
    const candidate = !this.#delegate && node.props.reusePaint && parentOpacity === 1 && parentScale === 1;
    const saved = candidate ? reusablePaint(node, this.#f) : undefined;
    if (!saved) {
      node.reusablePaint = undefined;
      if (!node.retained) this.#blend(node, parentOpacity * (this.#layer?.alpha ?? 1));
    }

    const duration = node.props.transition ?? 0;
    if (node.retained && this.#surface) this.#f.blends?.freeze(node, this.#f.now);
    const hover = node.props.hoverStyle;
    const press = node.props.pressStyle;
    let controlled: Set<string> | undefined;
    const pick = (key: (typeof transformChannels)[number], base: number) => {
      let v = base;
      const h = hover?.[key];
      const p = press?.[key];
      if (
        values instanceof HostedValues &&
        !node.retained &&
        ((node.hoverT && typeof h === 'number') || (node.pressT && typeof p === 'number'))
      ) {
        (controlled ??= new Set()).add(key);
        const source = style[key];
        if (typeof source === 'object') v = values.sample(node, source) ?? base;
      }
      if (typeof h === 'number') v += (h - v) * node.hoverT;
      if (typeof p === 'number') v += (p - v) * node.pressT;
      return v;
    };

    const transitions = transitionAnimates(node.props.transition);
    const axis = (key: 'scaleX' | 'scaleY' | 'anchorX' | 'anchorY' | 'rotate', fallback: number) => {
      if (!node.tweens.has(key)) {
        // A transaction can introduce the axis after mount. Seed its implicit
        // resting value without storing five extra channels on ordinary nodes.
        if (node.transactions?.has(key)) node.tweens.set(key, settledTween([fallback], this.#f.now));
        else if (!transitions && style[key] === undefined) return pick(key, fallback);
      }
      if (
        (key === 'scaleX' || key === 'scaleY') &&
        bound &&
        typeof style[key] !== 'object' &&
        typeof style.scale === 'object' &&
        bound.absoluteAxis(node.tweens.get(key))
      ) {
        const amount = this.#value(node, key, [0], duration)[0] ?? NaN;
        const tween = known(node.tweens.get(key), 'axis tween');
        const basis = bound.sample(node, style.scale) ?? style.scale.value;
        if (tween.spec && basis <= 0) {
          bound.absoluteAxes.add(tween);
          return pick(key, amount);
        }
        // As soon as the live uniform basis recovers, rejoin it without
        // changing the presented width/height on the handoff frame.
        const origin = tween.spec ? amount / basis : (style[key] ?? fallback);
        node.tweens.set(key, settledTween([origin], this.#f.now));
      }
      return pick(key, this.#value(node, key, [style[key] ?? fallback], duration)[0] ?? NaN);
    };
    // Only the exiting node drives a new pose. Descendants stay at the
    // presentation they had when their owner was removed.
    const frozen = node.retained && !node.exiting ? node.shown : undefined;
    const baseOpacity = this.#scalar(node, 'opacity', style.opacity ?? 1, duration);
    const tx = this.#scalar(node, 'translateX', style.translateX ?? 0, duration);
    const ty = this.#scalar(node, 'translateY', style.translateY ?? 0, duration);
    const pendingScale = node.transactions?.get('scale');
    const sc = this.#scalar(node, 'scale', style.scale ?? 1, duration);
    const bound =
      !node.retained &&
      this.#surface &&
      values instanceof HostedValues &&
      transformChannels.some((key) => typeof style[key] === 'object')
        ? values
        : undefined;
    const timelineHosted = bound || (!node.retained && node.ctx.timelines?.holds(node));
    // Reuse the presentation object on the surface. Measurements and tile
    // passes must never overwrite the last painted pose.
    const pose = frozen ??
      (this.#surface ? node.shown : undefined) ?? {
        opacity: 1,
        translateX: 0,
        translateY: 0,
        scale: 1,
        scaleX: 1,
        scaleY: 1,
        rotate: 0,
        anchorX: 0.5,
        anchorY: 0.5,
        hoverGlow: 0,
      };
    if (!frozen) {
      pose.opacity = pick('opacity', baseOpacity);
      pose.translateX = pick('translateX', tx);
      pose.translateY = pick('translateY', ty);
      pose.scale = pick('scale', sc);
      pose.scaleX = axis('scaleX', 1);
      pose.scaleY = axis('scaleY', 1);
      if (bound && (bound.absoluteAxis(node.tweens.get('scaleX')) || bound.absoluteAxis(node.tweens.get('scaleY'))))
        pose.scale = 1;
      pose.rotate = axis('rotate', 0);
      pose.anchorX = axis('anchorX', 0.5);
      pose.anchorY = axis('anchorY', 0.5);
      pose.hoverGlow = !style.glow && hover?.glow ? node.hoverT : 0;
    }
    if (!frozen && (node.props.enter || node.props.exit || node.phase)) {
      if (bound) controlled ??= new Set();
      const running = present(
        node,
        pose,
        this.#f.now,
        { scale: this.#scale, defaults: this.#defaults, reducedMotion: this.#f.reducedMotion },
        this.#surface,
        this.#f.textColor,
        controlled,
        bound
          ? (key) => {
              // A hover or press has already sampled and blended its own target.
              if (key === 'hoverGlow' || controlled?.has(key)) return;
              const source = style[key];
              if (typeof source === 'object') return bound.sample(node, source);
            }
          : undefined,
      );
      if (node.exiting && !running) return;
      if (running) this.#markChanging();
    }
    const timeline = node.retained ? node.retainedTimeline : node.ctx.timelines?.values(node);
    if (timeline && !node.retained) {
      pose.opacity = timeline.opacity ?? pose.opacity;
      pose.translateX = timeline.translateX ?? pose.translateX;
      pose.translateY = timeline.translateY ?? pose.translateY;
      pose.scale = timeline.scale ?? pose.scale;
    }
    const {
      opacity: localOpacity,
      translateX: dx,
      translateY: dy,
      scale: zoom,
      scaleX,
      scaleY,
      rotate: rotation,
      anchorX,
      anchorY,
    } = pose;
    if (this.#surface) {
      node.shown = pose;
      if (!node.retained) {
        node.retainedTimeline = timeline;
        node.shownColors = timeline?.background ? { background: timeline.background } : undefined;
        const origin = (node.shownOrigin ??= { x: px, y: py, now: this.#f.now, scale: parentScale });
        if (node.type === 'line' && node.props.relative && node.parent) {
          const { w, h } = node.parent.box;
          const basis = (origin.line ??= { w, h });
          basis.w = w;
          basis.h = h;
        }
        if (origin.correction) origin.correction = undefined;
        if (origin.attachment) origin.attachment = undefined;
        origin.scale = parentScale;
        origin.space = this.#layer;
        origin.now = this.#f.now;
        origin.x = px;
        origin.y = py;
      }
    }
    if (node.phase?.origin) {
      const saved = this.#surface ? node.phase.origin : { ...node.phase.origin };
      placeExit(node, saved, px, py, parentScale, this.#layer, this.#tile);
      parentScale = saved.scale;
      if (saved.correction && this.#bridge(node, saved, clip)) {
        px = py = 0;
        clip = undefined;
      } else {
        px = saved.x;
        py = saved.y;
      }
    }
    if (node.props.move !== undefined || node.tweens.has('moveX') || node.tweens.has('moveY')) {
      const context = { scale: this.#scale, defaults: this.#defaults, reducedMotion: this.#f.reducedMotion };
      const surface = this.#surface ? this.surface : undefined;
      const x = layoutOffset(node, 'x', this.#f.now, context, !!this.#f.resized, surface);
      const y = layoutOffset(node, 'y', this.#f.now, context, !!this.#f.resized, surface);
      if (surface && node.phase?.exit) node.phase.moveAt = this.#f.now;
      if (surface && !node.retained && node.shownOrigin) {
        node.shownOrigin.moveX = x;
        node.shownOrigin.moveY = y;
      }
      if (x !== undefined || y !== undefined) this.#markChanging();
      // Layout moves belong to placement. A hosted timeline replaces
      // the translation channel but must still see this displacement.
      px += (x ?? 0) * parentScale;
      py += (y ?? 0) * parentScale;
    }
    if (this.#surface && !node.retained) this.surface.place(node);
    let alphaFactor = parentOpacity;
    const breatheOnHost =
      style.breathe && this.#decorationTime !== undefined && canLoop(this.#f.batch, node, this.#f.nativeScrolling);
    if (style.breathe && this.#decorationTime !== undefined && !breatheOnHost) {
      // Record the clock used for this sample. Descendant tweens can settle
      // during the walk and make a future breath eligible for delegation.
      this.#markChanging();
      alphaFactor *= breatheFactor(style.breathe, node.id, this.#decorationTime);
    }
    if (node.retainedDisabled ?? node.props.disabled) alphaFactor *= 0.45;
    let opacity = localOpacity * alphaFactor;
    const localScale = Math.max(0, zoom);
    let sx = Math.max(0, scaleX) * localScale;
    let sy = Math.max(0, scaleY) * localScale;
    // With two bindings, each axis is an absolute layer scale. A local
    // presence sample replacing that binding must use the same units.
    if (bound && typeof style.scale === 'object' && timeline?.scale === undefined && controlled) {
      const independentX = controlled.has('scaleX') && typeof style.scaleX === 'object';
      const independentY = controlled.has('scaleY') && typeof style.scaleY === 'object';
      if (independentX || independentY) {
        const target = bound.sample(node, style.scale) ?? style.scale.value;
        const factor = controlled.has('scale') && target > 0 ? localScale / target : 1;
        if (independentX) sx = Math.max(0, scaleX) * factor;
        if (independentY) sy = Math.max(0, scaleY) * factor;
      }
    }
    let scale = parentScale * (sx === sy ? sx : Math.sqrt(sx * sy));
    const x = px + (node.box.x + dx) * parentScale;
    const y = py + (node.box.y + dy) * parentScale;
    let w = node.box.w * scale,
      h = node.box.h * scale;
    let ax = x + (node.box.w * parentScale - w) * anchorX,
      ay = y + (node.box.h * parentScale - h) * anchorY;
    const f = this.#f;
    const d = f.dpr;
    const blends = f.batch.blend ? f.blends : undefined;
    const hovering = blends?.active(node, 'hover'),
      pressing = blends?.active(node, 'press'),
      focusing = blends?.active(node, 'focus');
    const parent = this.#layer;
    const parentClip = parent && clip ? layerBounds(parent.matrix, clip) : clip;
    node.clip = parent?.clip ? (parentClip ? intersect(parent.clip, parentClip) : parent.clip) : parentClip;
    const moves = (state: Partial<ViewStyle> | undefined) =>
      state && transformChannels.some((key) => state[key] !== undefined);
    const alpha = opacity * (parent?.alpha ?? 1);
    const hosted = timelineHosted || (this.#delegate && (f.transitions?.moving(node) || (alpha > 0.003 && scale > 0)));
    const worldScale = scale * (parent?.scale ?? 1);
    node.layerMatrix = undefined;
    // A placement-only layer keeps existing per-primitive opacity and dimensions.
    // For motion or affine transforms the host composites the local content as
    // one group: changing the header alone can then reuse its display list.
    const group = Boolean(
      scaleX !== 1 ||
      scaleY !== 1 ||
      anchorX !== 0.5 ||
      anchorY !== 0.5 ||
      rotation !== 0 ||
      style.anchorX !== undefined ||
      style.anchorY !== undefined ||
      style.scaleX !== undefined ||
      style.scaleY !== undefined ||
      (!node.exiting && timeline) ||
      typeof style.opacity === 'object' ||
      typeof style.scale === 'object' ||
      typeof style.translateX === 'object' ||
      typeof style.translateY === 'object' ||
      typeof style.rotate === 'object' ||
      hosted ||
      (f.batch.openLayer && transformChannels.some((key) => node.tweens.get(key)?.spec)) ||
      transitions ||
      node.props.enter ||
      style.breathe ||
      moves(hover) ||
      moves(press),
    );
    if (
      f.batch.openLayer &&
      f.batch.closeLayer &&
      node.type !== 'line' &&
      node.id <= 0xffffff &&
      (hosted || (alpha > 0.003 && scale > 0)) &&
      (node.props.layer || group)
    ) {
      if (group) {
        scale = parentScale;
        w = node.box.w * scale;
        h = node.box.h * scale;
      }
      // The compositor replaces translation without disturbing layout placement.
      const originX = hosted ? px + node.box.x * parentScale : group ? x : ax;
      const originY = hosted ? py + node.box.y * parentScale : group ? y : ay;
      const props = {
        x: originX * d,
        y: originY * d,
        w: w * d,
        h: h * d,
        anchorX,
        anchorY,
        // Keep placement and hit testing on the node layer. The transient
        // fill layer alone applies the animated alpha until its run retires.
        opacity: group && !hovering?.fade && !pressing?.fade ? opacity : 1,
        translateX: hosted ? (x - originX) * d : 0,
        translateY: hosted ? (y - originY) * d : 0,
        scaleX: group ? sx : 1,
        scaleY: group ? sy : 1,
        rotation,
        cornerRadius: 0,
        clip: false,
      };
      bound?.bind(
        f.batch,
        node,
        (source) => {
          // Sample a copy; a rejected layer submission must not settle the
          // accepted clock. Use the uniform policy, not the axis policy.
          const target = typeof style.scale === 'number' ? style.scale : 1;
          let clock = source ? { ...source } : settledTween([1], f.now);
          const transition = transitionFor(node.props.transition, 'scale') ?? pendingScale;
          clock = this.#target(clock, [target], transition);
          const sample = sampleTween(clock, f.now, this.#defaults);
          if (sample.running) this.#markChanging();
          return { clock, value: sample.value[0] ?? NaN };
        },
        style,
        d * parentScale,
        alphaFactor,
        localScale,
        pose,
        sx,
        sy,
        timeline,
        sc,
        controlled,
      );
      f.batch.openLayer(node.id, props);
      node.layerMatrix = layerTransform(props, d, parent?.matrix);
      // Placement-only layers translate the inherited culling bounds, not
      // the renderer's scissor. A moving group or independent host transform
      // can expose different content without repainting the display list.
      let bounds: Box | undefined;
      if (!group && (this.#tile || !node.ctx.hostPlacesLayers))
        bounds = clip && parent?.cull ? intersect(clip, parent.cull) : (clip ?? parent?.cull);
      const layer: PaintedLayer = {
        parent,
        group,
        units: scale,
        props,
        dpr: d,
        id: node.id,
        cull: bounds && { x: bounds.x - ax, y: bounds.y - ay, w: bounds.w, h: bounds.h },
        omitIfEmpty: !!bounds && !this.#overlaps(clip, ax, ay, ax + w, ay + h),
        matrix: node.layerMatrix,
        clip: node.clip,
        alpha: group && !hosted ? alpha : (parent?.alpha ?? 1),
        scale: worldScale / scale,
      };
      // Keep the object while the space is unchanged, so what is inside can tell.
      if (!node.paintedLayer || !samePaintedLayer(node.paintedLayer, layer)) node.paintedLayer = layer;
      this.#layer = node.paintedLayer;
      if (this.#surface && hosted) this.surface.track(node, this.#layer);
      if (group) opacity = 1;
      ax = ay = 0;
      clip = undefined;
    }
    const box = { x: ax, y: ay, w, h };
    node.hitLayer = this.#layer?.id;
    node.layerBox = this.#layer && box;
    node.abs = this.#layer ? layerBounds(this.#layer.matrix, box) : box;
    node.paintedOpacity = alpha;
    node.paintedScale = worldScale;
    node.paintedScrollY =
      node.retained && node.shownOrigin?.scroll
        ? node.shownOrigin.scroll.y
        : node.scrollY + (node.scrollDriver?.elasticOffset?.(node.scrollY) ?? node.overscrollY);

    const suppressed = !hosted && (alpha <= 0.003 || scale <= 0);
    if (this.#surface && !node.retained && node.shownOrigin) this.surface.suppress(node.shownOrigin, suppressed);
    if (suppressed) return;
    this.#measured?.push(node);
    if (node.retained) inputEnabled = false;
    else this.visible.push(node);
    const time = this.#decorationTime;
    const amplitude = style.breathe;
    if (amplitude && time !== undefined && breatheOnHost) {
      openEffect(f.batch, node, 'breathe', this.#scale + ':' + amplitude, () => ({
        property: 'opacity',
        target: 1,
        spec: breatheSpec(amplitude, node.id, time, this.#scale),
      }));
      this.#effect = node;
    } else if (hovering?.fade || pressing?.fade) {
      // Fade the fill and any incoming or outgoing focus ring as a single
      // group, without changing the placement layer or the node's hit mask.
      const fading = hovering?.fade ? hovering : pressing;
      if (fading) blends?.openFade(f.batch, fading);
      this.#effect = node;
    }
    const pe = node.props.pointerEvents ?? 'auto';
    if (
      inputEnabled &&
      pe === 'auto' &&
      (node.props.tooltip ||
        node.props.onPress ||
        node.props.cursor !== undefined ||
        node.props.role === 'textbox' ||
        node.props.role === 'link' ||
        node.props.role === 'heading' ||
        node.props.focusable ||
        node.props.onPointerDown ||
        node.props.onPointerMove ||
        node.props.onPointerUp ||
        node.props.onWheel ||
        node.props.onHover ||
        node.props.block ||
        node.props.role === 'tablist' ||
        node.props.role === 'dialog' ||
        node.props.role === 'region' ||
        node.props.role === 'listitem' ||
        node.props.role === 'list' ||
        node.props.role === 'listbox' ||
        style.overflow === 'scroll')
    )
      this.hitList.push(node);

    // Keep walking for focus, overflow, and transition sampling. Suppress only
    // paint that cannot contribute to the inherited clip.
    const radius =
      Math.max(
        0,
        this.#scalar(node, 'borderRadius', style.borderRadius ?? 0, typeof duration === 'number' ? 0 : duration),
      ) *
      d *
      scale;
    const treatment =
      f.batch.surface && (style.corners || style.edges) && w > 0 && h > 0
        ? resolveTreatments(style, w * d, h * d, radius, scale * d)
        : undefined;
    const reach = treatment?.overhang;
    const b = (
      reach
        ? this.#overlaps(
            clip,
            ax - reach.left / d,
            ay - reach.top / d,
            ax + w + reach.right / d,
            ay + h + reach.bottom / d,
          )
        : this.#overlaps(clip, ax, ay, ax + w, ay + h)
    )
      ? f.batch
      : emptyRenderer;
    const stateColor = (key: 'background' | 'borderColor' | 'color' | 'tint', base: string | undefined): Rgba => {
      // Blend over the transitioning base, not into its model target. Otherwise
      // every state sample starts another transition and consumes pending specs.
      const held = node.retained && node.shownColors?.[key];
      if (held) return held;
      const model = this.#value(node, key, [...this.#color(base)], duration);
      if (!isColor(model)) throw new Error('Expected four color channels');
      let c: Rgba = model;
      const h = hover?.[key];
      const p = key === 'background' || key === 'borderColor' ? press?.[key] : undefined;
      if (typeof h === 'string' && node.hoverT && !hovering) c = mixColor(c, this.#color(h), node.hoverT);
      if (typeof p === 'string' && node.pressT && !pressing) c = mixColor(c, this.#color(p), node.pressT);
      if (this.#surface && c !== model) {
        // A retiring node may already carry another local interaction.
        // Preserve that accepted snapshot until this freeze is submitted.
        if (node.retained && node.shownColors) node.shownColors = { ...node.shownColors };
        (node.shownColors ??= {})[key] = c;
      }
      return c;
    };
    const fade = (c: Rgba, a = opacity): Rgba => [c[0] * a, c[1] * a, c[2] * a, c[3] * a];

    const statePaint: StatePaint = (key, c, alpha = opacity) => {
      const off = fade(c, alpha);
      if (!blends || ((key === 'background' || key === 'borderColor') && b === emptyRenderer)) return off;
      const h = hover?.[key],
        p = key === 'background' || key === 'borderColor' ? press?.[key] : undefined;
      const run =
        hovering && typeof h === 'string' ? hovering : pressing && typeof p === 'string' ? pressing : undefined;
      if (!run) return off;
      const endpoint = run === hovering ? h : p;
      if (typeof endpoint !== 'string') return off;
      const on = this.#color(endpoint);
      if (this.#armed) (run.colors ??= {})[key] ??= { off: c, on };
      return blends.tag(f.batch, run, off, fade(on, alpha));
    };
    // Glow sits behind everything else of this node.
    const glow = style.glow ?? (hovering || pose.hoverGlow > 0.01 ? hover?.glow : undefined);
    if (glow) {
      const spread = (glow.spread ?? 24) * d * scale;
      const g = this.#color(glow.color);
      const strength = style.glow ? 1 : pose.hoverGlow;
      const reach = spread / d;
      const glowY = ay + finite(glow.offsetY) * scale;
      if (this.#overlaps(clip, ax - reach, glowY - reach, ax + w + reach, glowY + h + reach)) {
        const time = this.#decorationTime;
        const loop = canLoop(f.batch, node) && time !== undefined && glow.pulse;
        if (loop) {
          openEffect(f.batch, node, 'glow', String(this.#scale), () => ({
            property: 'glowPulse',
            target: 2 * Math.PI,
            spec: glowSpec(node.id, time, this.#scale),
          }));
          f.batch.patch?.('glowPulse', glow.pulse);
        } else if (time !== undefined && glow.pulse) this.#markChanging();
        f.batch.glow(
          (ax + w / 2) * d,
          (glowY + h / 2) * d,
          (w / 2) * d + spread,
          (h / 2) * d + spread,
          hovering && blends && !style.glow
            ? blends.tag(f.batch, hovering, [0, 0, 0, 0], fade(g))
            : fade(g, opacity * strength),
          glow.falloff ?? 3,
          loop || this.#decorationTime === undefined ? 0 : (glow.pulse ?? 0),
          loop || !glow.pulse || this.#decorationTime === undefined
            ? node.id
            : pulsePhase(node.id, f, this.#decorationTime, this.#scale),
          glow.profile === 'linear',
        );
        if (loop) f.batch.closeLayer?.();
      }
    }

    const sigma = (style.backdropBlur ?? 0) * d * scale;
    if (b.backdrop && Number.isFinite(sigma) && sigma > 0 && w > 0 && h > 0 && opacity > 0) {
      b.backdrop(ax * d, ay * d, w * d, h * d, treatment ?? roundedBox(w * d, h * d, radius), sigma, opacity);
    }

    // Background (solid or gradient) and border.
    if (Array.isArray(style.background)) {
      const top = fade(this.#color(style.background[0]));
      const bottom = fade(this.#color(style.background[1]));
      if (treatment) b.surface?.(ax * d, ay * d, w * d, h * d, top, bottom, treatment, 0);
      else b.gradient(ax * d, ay * d, w * d, h * d, top, bottom, radius);
    } else if (style.background || hover?.background || press?.background || node.recoveringColor('background')) {
      if (this.#delegate) b.patch?.('background');
      const color = timeline?.background
        ? fade(timeline.background)
        : statePaint('background', stateColor('background', style.background as string | undefined));
      if (treatment) b.surface?.(ax * d, ay * d, w * d, h * d, color, color, treatment, 0);
      else b.rect(ax * d, ay * d, w * d, h * d, color, radius);
    }
    const light = style.innerGlow;
    if (light && b.innerGlow && w > 0 && h > 0) {
      const unit = d * scale;
      const sigma = light.sigma * unit;
      const floor = Math.max(0, Math.min(finite(light.floor), 1));
      const pointer =
        light.followPointer && f.pointer
          ? this.#layer
            ? unproject(this.#layer.matrix, f.pointer[0], f.pointer[1])
            : { x: f.pointer[0], y: f.pointer[1] }
          : undefined;
      const absent = light.followPointer && !pointer;
      const cx = light.followPointer ? ((pointer?.x ?? ax) - ax) * d : light.x * unit;
      const cy = light.followPointer ? ((pointer?.y ?? ay) - ay) * d : light.y * unit;
      if (Number.isFinite(sigma) && sigma > 0 && Number.isFinite(cx) && Number.isFinite(cy)) {
        b.innerGlow(
          ax * d,
          ay * d,
          w * d,
          h * d,
          fade(this.#color(light.color), opacity * (absent ? floor : 1)),
          treatment ?? roundedBox(w * d, h * d, radius),
          [cx, cy, sigma, absent ? 1 : floor],
          treatment ? 0 : Math.max(0, finite(light.edgeFade) * unit),
        );
      }
    }
    if (node.props.fill !== undefined) {
      const [fill = NaN] = this.#value(node, 'fill', [Math.max(0, Math.min(1, node.props.fill))], duration || 350);
      const patched = this.#delegate && !!b.patch;
      if (patched) b.patch?.('fill', fill);
      if (patched || fill > 0.001)
        b.rect(
          ax * d,
          ay * d,
          w * (patched ? 1 : fill) * d,
          h * d,
          fade(this.#color(node.props.fillColor ?? '#3be3c6')),
          radius,
        );
    }
    const { progressRing, progressBar } = node.props;
    if (progressRing || progressBar) {
      const amount = (key: 'progressRing' | 'progressBar', value?: number) => {
        if (value === undefined) return;
        const target = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
        const [current = NaN] = this.#value(node, key, [target], node.props.transition ?? 200);
        return Math.max(0, Math.min(1, current));
      };
      // Sample offscreen channels too, so re-entering the clip never restarts a tween.
      const ringValue = amount('progressRing', progressRing?.value);
      const barValue = amount('progressBar', progressBar?.value);
      if (b !== emptyRenderer && w > 0 && h > 0) {
        const box = { x: ax * d, y: ay * d, w: w * d, h: h * d };
        const time = this.#loopTime;
        if (progressRing) {
          const width =
            progressRing.width === undefined ? Math.max(1.5 * scale, Math.min(w, h) / 8) : progressRing.width * scale;
          const moving = drawProgressRing(
            b,
            box,
            fade(this.#color(progressRing.color ?? f.emphasisColor)),
            progressRing.trackColor === undefined ? undefined : fade(this.#color(progressRing.trackColor)),
            width * d,
            ringValue,
            time,
            node,
            this.#scale,
            // Quantize fallback spans on the surface grid, not the layer's local grid.
            (this.#layer?.matrix[4] ?? 0) * d,
            (this.#layer?.matrix[5] ?? 0) * d,
          );
          if (moving) this.#markChanging();
        }
        if (progressBar) {
          const moving = drawProgressBar(
            b,
            node,
            this.#scale,
            box,
            fade(this.#color(progressBar.color ?? f.emphasisColor)),
            barValue,
            time,
            f.reducedMotion,
          );
          if (moving) this.#markChanging();
        }
      }
    }
    const bw = style.borderWidth ?? (style.borderColor ? 1 : 0);
    if (
      bw > 0 &&
      (style.borderColor || hover?.borderColor || press?.borderColor || node.recoveringColor('borderColor'))
    ) {
      if (this.#delegate) b.patch?.('borderColor');
      const color = statePaint('borderColor', stateColor('borderColor', style.borderColor));
      if (treatment) b.surface?.(ax * d, ay * d, w * d, h * d, color, color, treatment, bw * d * scale);
      else b.ring(ax * d, ay * d, w * d, h * d, color, radius, bw * d * scale);
    }
    if ((node.focusT > 0 || focusing) && this.#overlaps(clip, ax - 3, ay - 3, ax + w + 3, ay + h + 3)) {
      const pad = 3 * d;
      if (this.#delegate) f.batch.patch?.('focusRing', pad);
      f.batch.ring(
        ax * d - pad,
        ay * d - pad,
        w * d + pad * 2,
        h * d + pad * 2,
        focusing && blends
          ? blends.tag(f.batch, focusing, [0, 0, 0, 0], fade(this.#color(f.focusRing)))
          : fade(this.#color(f.focusRing), opacity * node.focusT),
        radius + pad,
        1.5 * d,
      );
    }

    // Children, clipped and scrolled if needed.
    const clips = style.overflow === 'hidden' || style.overflow === 'scroll';
    let childClip = clip;
    if (clips) {
      const box = { x: ax, y: ay, w, h };
      childClip = clip ? intersect(clip, box) : box;
    }
    const children = node.paintOrder();
    if (childClip !== clip)
      f.batch.setClip(childClip ? [childClip.x * d, childClip.y * d, childClip.w * d, childClip.h * d] : undefined);
    // Content.
    let shaped: ShapedText | undefined;
    if (node.type === 'text')
      shaped = this.#text(
        node,
        style,
        ax,
        ay,
        scale,
        opacity,
        stateColor,
        statePaint,
        childClip,
        saved === true ? undefined : saved,
      );
    else if (node.type === 'texts') this.#texts(node, style, ax, ay, scale, opacity, clip);
    else if (node.type === 'rects') this.#rects(node, ax, ay, w, h, scale, opacity, childClip);
    else if (node.type === 'image')
      this.#image(node, style, ax, ay, w, h, radius, opacity, stateColor, statePaint, clip);
    else if (node.props.editor) {
      const field = this.#surface || this.#tile ? node.ctx.fields?.paint(node, scale * d) : undefined;
      if (field) this.#image(node, { fit: 'fill' }, ax, ay, w, h, 0, opacity, stateColor, statePaint, childClip, field);
    } else if (node.type === 'line')
      this.#line(
        node,
        // Endpoints are in the parent's coordinate system, not the Yoga box.
        px + dx * parentScale,
        py + dy * parentScale,
        opacity,
        node.phase?.origin?.line ?? node.parent?.box,
        parentScale,
        localScale,
        clip,
      );

    if (candidate && !saved) node.reusablePaint = rememberPaint(node, f, shaped);
    const scrolls = style.overflow === 'scroll';
    const across = scrolls && horizontal(node);
    const ox = across ? -node.paintedScrollY : 0;
    const oy = scrolls && !across ? (node.props.scrollContent?.origin ?? 0) - node.paintedScrollY : 0;
    const native = this.#f.nativeScrolling?.has(node);
    const previousFrame = this.#f;
    if (native) {
      this.#f = { ...this.#f, batch: emptyRenderer };
      if (this.#recording) this.#cache.detach();
    }
    const run = this.#surface && scrolls && childClip ? f.scrolls?.get(node) : undefined;
    if (scrolls || node.scrollLayer) node.scrollLayer = undefined;
    try {
      if (run && childClip)
        this.#scrolled(node, run, ax, ay, w, h, opacity, childClip, scale, inputEnabled && pe !== 'none');
      else
        for (const child of children)
          this.#node(child, ax + ox * scale, ay + oy * scale, opacity, childClip, scale, inputEnabled && pe !== 'none');
    } finally {
      this.#f = previousFrame;
    }
    if (this.#surface && !node.retained && node.shownOrigin && (scrolls || node.shownOrigin.scroll))
      this.surface.scroll(
        node.shownOrigin,
        scrolls ? node.paintedScrollY : undefined,
        scale,
        node.hitLayer,
        node.anchorShift,
        across,
      );
    if (childClip !== clip) f.batch.setClip(clip ? [clip.x * d, clip.y * d, clip.w * d, clip.h * d] : undefined);

    if (!native && !node.scrollDriver && scrolls && w > 0 && h > 0 && node.contentHeight > viewportOf(node) + 1) {
      const shown = showThumb(node, f.now, this.#defaults, this.#scale);
      if (shown > 0) {
        if (node.thumb) this.#indicators.push(node.thumb);
        const { length, start, track, travel, extent, width, inset } = geometry(node);
        const edge = (track + width) / 2;
        const left = across ? ax + start + inset : ax + w - edge;
        const top = across ? ay + h - edge : ay + start + inset;
        const thumbW = across ? length - 2 * inset : width;
        const thumbH = across ? width : length - 2 * inset;
        if (this.#overlaps(clip, left, top, left + thumbW, top + thumbH)) {
          // The host moves the thumb along with the content.
          const moved = run?.placed && f.batch.openLayer ? start * d : 0;
          if (run?.placed && f.batch.openLayer) {
            run.placed.thumb = (travel / extent) * d;
            f.batch.openLayer(run.thumb, this.#shift(w * d, h * d, across ? moved : 0, across ? 0 : moved));
          }
          b.rect(
            left * d - (across ? moved : 0),
            top * d - (across ? 0 : moved),
            thumbW * d,
            thumbH * d,
            fade(this.#color('#80808073'), opacity * shown),
            (width * d) / 2,
          );
          if (run?.placed) f.batch.closeLayer?.();
        }
      }
    } else node.thumb = undefined;
  }

  #shift(w: number, h: number, translateX: number, translateY: number) {
    return {
      ...{ x: 0, y: 0, w, h, anchorX: 0, anchorY: 0, opacity: 1, translateX, translateY },
      ...{ scaleX: 1, scaleY: 1, rotation: 0, cornerRadius: 0, clip: false },
    };
  }
  /** The content of a region that the host is scrolling: all that it will pass, in a layer that it moves. */
  #scrolled(
    node: HostNode,
    run: ScrollRun,
    ax: number,
    ay: number,
    w: number,
    h: number,
    opacity: number,
    clip: Box,
    scale: number,
    inputEnabled: boolean,
  ) {
    const { batch, dpr } = this.#f;
    const parent = this.#layer;
    const across = horizontal(node);
    const moved = -node.paintedScrollY * scale * dpr;
    const props = this.#shift(w * dpr, h * dpr, across ? moved : 0, across ? 0 : moved);
    const shown = parent?.cull ? intersect(clip, parent.cull) : clip;
    const before = run.range.start * scale;
    const along = (run.range.end - run.range.start) * scale - viewportOf(node) * scale;
    const bounds = parent ? layerBounds(parent.matrix, clip) : clip;
    const layer: PaintedLayer = {
      parent,
      group: false,
      units: scale,
      props,
      dpr,
      id: run.content,
      scrolls: true,
      cull: across
        ? { ...shown, x: shown.x + before, w: shown.w + along }
        : { ...shown, y: shown.y + before, h: shown.h + along },
      omitIfEmpty: false,
      matrix: layerTransform(props, dpr, parent?.matrix),
      clip: parent?.clip ? intersect(parent.clip, bounds) : bounds,
      alpha: parent?.alpha ?? 1,
      scale: parent?.scale ?? 1,
    };
    if (!run.layer || !samePaintedLayer(run.layer, layer)) run.layer = layer;
    node.scrollLayer = this.#layer = run.layer;
    run.placed = { content: scale * dpr, thumb: 0, across };
    batch.openLayer?.(run.content, props);
    try {
      const top = across ? ay : ay + (node.props.scrollContent?.origin ?? 0) * scale;
      for (const child of node.paintOrder()) this.#node(child, ax, top, opacity, undefined, scale, inputEnabled);
    } finally {
      this.#layer = parent;
      batch.closeLayer?.();
    }
    if (!run.rests) this.#markChanging();
  }

  /** TextBatch: its rectangles, then its texts, each on whole device pixels as layout would put a node. */
  #texts(
    node: HostNode,
    style: TextStyleProp,
    x: number,
    y: number,
    scale: number,
    opacity: number,
    clip: Box | undefined,
  ) {
    const { batch } = this.#f;
    const provider = node.ctx.nativeText;
    const runs = known(node.batchRuns, 'text batch runs');
    if (!node.retained) node.props.batch?.attach(node);
    let content = node.retained ? runs.shown : node.props.batch?.content;
    if (!content || !provider || !batch.textRun) return;
    if (this.#surface && !node.retained) {
      runs.owned = this.#armed;
      content = runs.shown = runs.owned ? copyRows(content) : content;
    }
    const d = this.#f.dpr;
    const snap = (value: number) => Math.round(value * d) * scale;
    const fade = (color: string): Rgba => {
      const c = this.#color(color);
      return [c[0] * opacity, c[1] * opacity, c[2] * opacity, c[3] * opacity];
    };
    // From the device pixels that are drawn: rounding moves them by up to half a pixel of the batch's own scale.
    const shown = (left: number, top: number, width: number, height: number, around: number) =>
      this.#overlaps(
        clip,
        left / d - around,
        top / d - around,
        (left + width) / d + around,
        (top + height) / d + around,
      );
    for (const { x: left, y: top, width, height, color } of content.rects) {
      const [rx, ry] = [x * d + snap(left), y * d + snap(top)];
      const w = Math.max(1, snap(left + width) - snap(left));
      const h = snap(top + height) - snap(top);
      if (shown(rx, ry, w, h, 1 / d)) batch.rect(rx, ry, w, h, fade(color));
    }
    const shaped = runs.shape(content.texts, provider, node.textStyle(), style.weight ?? 0);
    for (const { x: left, y: top, height, text, color } of content.texts) {
      const run = known(shaped.get(text), 'shaped batch text');
      const [rx, ry] = [x * d + snap(left), y * d + snap(top + (height - run.height) / 2)];
      const around = spill(node.textStyle(), text.length) * scale;
      if (!shown(rx, ry, run.width * scale * d, run.height * scale * d, around)) continue;
      const c = fade(color);
      batch.textRun(run.id, rx, ry, scale * d, c, c);
    }
  }

  #text(
    node: HostNode,
    style: TextStyleProp,
    x: number,
    y: number,
    scale: number,
    opacity: number,
    stateColor: (k: 'color', base: string | undefined) => Rgba,
    statePaint: StatePaint,
    clip: Box | undefined,
    cached?: ShapedText | NativeTextRun,
  ) {
    const f = this.#f;
    const d = f.dpr;
    const base = stateColor('color', style.color ?? f.textColor);
    const mark = (line: boolean, marks: ReturnType<typeof spanMarks> | undefined) => {
      for (const m of marks ?? []) {
        if (m.line !== line) continue;
        const [left, right] = [Math.round((x + m.x * scale) * d), Math.round((x + (m.x + m.w) * scale) * d)];
        const top = Math.round((y + m.y * scale) * d);
        const bottom = line
          ? top + Math.max(1, Math.round(m.h * scale * d))
          : Math.round((y + (m.y + m.h) * scale) * d);
        const c = m.color === undefined ? base : this.#color(m.color);
        f.batch.rect(
          left,
          top,
          right - left,
          bottom - top,
          m.color === undefined
            ? statePaint('color', base)
            : [c[0] * opacity, c[1] * opacity, c[2] * opacity, c[3] * opacity],
          m.radius * scale * d,
        );
      }
    };
    if (node.ctx.nativeText) {
      if (!f.batch.textRun) return;
      const plain = cached && 'id' in cached && opacity === 1 ? cached : undefined;
      // Shaping keeps the run alive while it is outside the clip.
      const run = plain ?? known(node.nativeShape(node.box.w, 1), 'native text run');
      const ts = node.textStyle();
      const size = ts.size * scale;
      const spans = run.runs && node.spanPaint();
      let reach = spill(ts, node.text.length);
      if (spans && ts.spans) {
        reach = ts.spans.reduce((most, s) => Math.max(most, s.size ?? 0), reach);
        reach += spans.reduce((most, s) => Math.max(most, s.box?.paddingY ?? 0), 0);
      }
      const around = reach * scale;
      const [start, end] = lineReach(style.textAlign, run.width, node.box.w);
      const [left, wide, high] = [x + start * scale, (end - start) * scale, run.height * scale];
      if (this.#recording) this.#cache.text(left, y, wide, high, around);
      if (!this.#overlaps(clip, left - around, y - around, left + wide + around, y + high + around)) return;
      if (plain && !run.runs) {
        f.batch.textRun(plain.id, x * d, y * d, scale * d, this.#color(style.color), this.#color(f.emphasisColor));
        return;
      }
      const fade = (color: Rgba): Rgba => [
        color[0] * opacity,
        color[1] * opacity,
        color[2] * opacity,
        color[3] * opacity,
      ];
      const marks = spans && spanMarks(run, spans);
      mark(false, marks);
      const selection = node.props.nativeSelection;
      if (selection) {
        const caret = selection.start === selection.end;
        const color = fade(this.#color(caret ? selection.caretColor : selection.color));
        for (const [rx, ry, rw, rh] of node.ctx.nativeText.range(run.id, selection.start, selection.end)) {
          f.batch.rect(
            (x + rx * scale) * d,
            (y + ry * scale) * d,
            caret ? Math.max(1, d) : rw * scale * d,
            rh * scale * d,
            color,
          );
        }
      }
      if (style.shadow) {
        const shadow: Rgba = [0, 0, 0, 0.7 * opacity];
        f.batch.textRun(run.id, x * d, (y + Math.max(1.5, size * 0.04)) * d, scale * d, shadow, shadow);
      }
      mark(true, marks);
      const emphasis = fade(this.#color(style.emphasisColor ?? f.emphasisColor));
      if (run.runs) {
        if (!f.batch.textFragment) throw new Error('Native spans require a textFragment renderer');
        for (const [index, fragment] of run.runs.entries()) {
          const own = spans?.[fragment.span]?.color;
          const color = own === undefined ? statePaint('color', base) : fade(this.#color(own));
          f.batch.textFragment(run.id, index, x * d, y * d, scale * d, color, own === undefined ? emphasis : color);
        }
      } else f.batch.textRun(run.id, x * d, y * d, scale * d, statePaint('color', base), emphasis);
      return;
    }
    const ts = node.textStyle();
    const shaped = cached && 'glyphs' in cached ? cached : f.fonts.shape(node.text, ts, node.box.w);
    const size = ts.size * scale;
    // Decoration and shadows may leave the glyphs and lines by less than the text's largest size, and
    // backgrounds by their padding too.
    const spans = shaped.runs && node.spanPaint();
    const around =
      (ts.spans ?? []).reduce((most, span) => Math.max(most, (span.size ?? 0) * scale), size) +
      (spans ?? []).reduce((most, { box }) => Math.max(most, (box?.paddingY ?? 0) * scale), 0);
    const [x0, y0, x1, y1] = ink(shaped);
    const [left, top, wide, high] = [x + x0 * scale, y + y0 * scale, (x1 - x0) * scale, (y1 - y0) * scale];
    if (this.#recording) this.#cache.text(left, top, wide, high, around);
    if (!this.#overlaps(clip, left - around, top - around, left + wide + around, top + high + around)) return shaped;
    const range = (font: ReturnType<typeof f.fonts.get>, own?: number) =>
      Math.max(1, font.distanceRange * (((own === undefined ? size : own * scale) * d) / font.atlasEm));
    const marks = spans && spanMarks(shaped, spans);
    mark(false, marks);
    const emph = this.#color(style.emphasisColor ?? f.emphasisColor);
    const weight = style.weight ?? 0;
    const oy = 0;
    const selected = node.textSelection;
    if (selected && selected[0] < selected[1]) {
      const [r, g, b, a] = f.selectionColor ? this.#color(f.selectionColor) : [0.16, 0.36, 0.75, 1];
      const { cells } = shaped.selection;
      let cellIndex = 0;
      for (let i = 0; i < shaped.selection.lines.length; i++) {
        const line = known(shaped.selection.lines[i], 'selection line');
        let left: number | undefined,
          right = 0;
        for (let cell = cells[cellIndex]; cell?.line === i; cell = cells[++cellIndex]) {
          if (cell.end <= selected[0] || cell.start >= selected[1]) continue;
          left ??= cell.x0;
          right = cell.x1;
        }
        const gap = selectedBreakWidth(shaped.selection.lines, i, selected[0], selected[1]);
        if (gap) {
          left ??= line.x + line.width;
          right = line.x + line.width + gap;
        }
        if (left === undefined) continue;
        f.batch.rect(
          (x + left * scale) * d,
          (y + line.y * scale) * d,
          (right - left) * scale * d,
          line.height * scale * d,
          [r * opacity, g * opacity, b * opacity, a * opacity],
          0,
        );
      }
    }
    if (style.shadow) {
      // A soft drop shadow: same glyphs, offset, with a widened edge.
      const sh: Rgba = [0, 0, 0, 0.7 * opacity];
      const off = Math.max(1.5, size * 0.04);
      for (const g of shaped.glyphs) {
        if (
          (clip || this.#layer?.cull) &&
          !this.#overlaps(clip, x + g.x0 * scale, y + g.y0 * scale + off, x + g.x1 * scale, y + g.y1 * scale + off)
        )
          continue;
        const font = f.fonts.get(g.font);
        f.batch.glyph(
          font,
          (x + g.x0 * scale) * d,
          (y + oy + g.y0 * scale + off) * d,
          (x + g.x1 * scale) * d,
          (y + oy + g.y1 * scale + off) * d,
          g.uv,
          sh,
          Math.max(1, range(font, g.size) * 0.3),
          ((g.span === undefined ? undefined : spans?.[g.span]?.weight) ?? weight) + 0.1,
        );
      }
    }
    mark(true, marks);
    for (const g of shaped.glyphs) {
      if (
        (clip || this.#layer?.cull) &&
        !this.#overlaps(clip, x + g.x0 * scale, y + g.y0 * scale, x + g.x1 * scale, y + g.y1 * scale)
      )
        continue;
      const font = f.fonts.get(g.font);
      const span = g.span === undefined ? undefined : spans?.[g.span];
      const c: Rgba =
        selected && g.end > selected[0] && g.start < selected[1]
          ? [1, 1, 1, 1]
          : span?.color !== undefined
            ? this.#color(span.color)
            : g.emphasis
              ? emph
              : base;
      f.batch.glyph(
        font,
        (x + g.x0 * scale) * d,
        (y + oy + g.y0 * scale) * d,
        (x + g.x1 * scale) * d,
        (y + oy + g.y1 * scale) * d,
        g.uv,
        c === base ? statePaint('color', base) : [c[0] * opacity, c[1] * opacity, c[2] * opacity, c[3] * opacity],
        range(font, g.size),
        (span?.weight ?? weight) + (g.emphasis ? 0.03 : 0),
      );
    }
    return shaped;
  }

  #image(
    node: HostNode,
    style: ImageStyleProp,
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    opacity: number,
    stateColor: (k: 'tint', base: string | undefined) => Rgba,
    statePaint: StatePaint,
    clip: Box | undefined,
    src = node.props.src,
  ) {
    const f = this.#f;
    const d = f.dpr;
    const tint = stateColor('tint', style.tint ?? '#ffffff');
    const draw = (src: string | undefined, alpha: number) => {
      if (!src || alpha <= 0.001) return;
      const tex = this.#recording ? this.#cache.image(src, w * d, h * d) : f.textures.get(src, w * d, h * d);
      if (!tex) return;
      const fit = style.fit ?? 'cover';
      let uv: [number, number, number, number] = [0, 0, 1, 1];
      let [dx, dy, dw, dh] = [x, y, w, h];
      const logicalWidth = tex.logicalWidth;
      const logicalHeight = tex.logicalHeight;
      const ia =
        logicalWidth !== undefined &&
        logicalHeight !== undefined &&
        Number.isFinite(logicalWidth) &&
        Number.isFinite(logicalHeight) &&
        logicalWidth > 0 &&
        logicalHeight > 0
          ? logicalWidth / logicalHeight
          : tex.width / tex.height;
      const ba = w / Math.max(h, 1e-3);
      if (fit === 'cover') {
        if (ia > ba) {
          const span = ba / ia;
          const fx = style.focusX ?? 0.5;
          const u0 = (1 - span) * fx;
          uv = [u0, 0, u0 + span, 1];
        } else {
          const span = ia / ba;
          const fy = style.focusY ?? 0.5;
          const v0 = (1 - span) * fy;
          uv = [0, v0, 1, v0 + span];
        }
      } else if (fit === 'contain') {
        if (ia > ba) {
          dh = w / ia;
          dy = y + (h - dh) / 2;
        } else {
          dw = h * ia;
          dx = x + (w - dw) / 2;
        }
      }
      if (style.flipX) uv = [uv[2], uv[1], uv[0], uv[3]];
      if (style.flipY) uv = [uv[0], uv[3], uv[2], uv[1]];
      const a = opacity * alpha;
      if (a * tint[3] > 0.003) {
        const local = { x: dx, y: dy, w: dw, h: dh };
        const bounds = this.#layer ? layerBounds(this.#layer.matrix, local) : local;
        const previous = this.imageBounds.get(node);
        if (previous) previous.push(bounds);
        else this.imageBounds.set(node, [bounds]);
      }
      if (!this.#overlaps(clip, dx, dy, dx + dw, dy + dh)) return;
      f.batch.image(
        tex,
        dx * d,
        dy * d,
        dw * d,
        dh * d,
        uv,
        statePaint('tint', tint, a),
        radius,
        style.desaturate ?? 0,
        style.darken ?? 0,
      );
    };
    const props = node.props;
    const [mix = NaN] = this.#value(node, 'mix', [props.mix ?? 0], props.transition ?? 600);
    draw(src, 1);
    if (props.src2) draw(props.src2, mix);
  }

  #rects(
    node: HostNode,
    x: number,
    y: number,
    w: number,
    h: number,
    scale: number,
    opacity: number,
    drawClip: Box | undefined,
  ) {
    const p: RectBatchProps | undefined = node.retained ? node.shownRects : rectBatchProps(node);
    if (!p) return;
    if (!p.x || !p.y || !p.width || !p.height || !p.colorIndex || !p.palette) return;
    if (w <= 0 || h <= 0 || scale <= 0 || opacity <= 0) return;
    const count = Math.min(
      p.count ?? Infinity,
      p.x.length,
      p.y.length,
      p.width.length,
      p.height.length,
      p.colorIndex.length,
    );
    const radius = (p.radius ?? 0) * scale * this.#f.dpr;
    if (!Number.isSafeInteger(count) || count < 0 || !Number.isFinite(radius) || radius < 0)
      throw new Error('Invalid rectangle batch count or radius');
    if (this.#surface && !node.retained)
      node.shownRects = this.#armed ? rememberRects(node.spareRects, p, count) : undefined;
    const { x: xs, y: ys, width, height, colorIndex, palette } = this.#surface ? (node.shownRects ?? p) : p;
    const d = this.#f.dpr;
    const colors = palette.map((color): Rgba | undefined => {
      const c = this.#color(color);
      return c[3] * opacity > 0 ? [c[0] * opacity, c[1] * opacity, c[2] * opacity, c[3] * opacity] : undefined;
    });
    const matrix = this.#layer?.matrix;
    const pixelSnap = !!p.pixelSnap && (!matrix || (matrix[0] > 0 && matrix[3] > 0 && !matrix[1] && !matrix[2]));
    const run: RectRun = {
      pixelSnap,
      ...(pixelSnap && matrix ? { snapTransform: [matrix[0], matrix[3], matrix[4] * d, matrix[5] * d] as const } : {}),
      x: xs,
      y: ys,
      width,
      height,
      colorIndex,
      colors,
      count,
      originX: x * d,
      originY: y * d,
      scale: scale * d,
      right: w / scale,
      bottom: h / scale,
      radius,
    };
    if (!this.#overlaps(drawClip, x, y, x + w, y + h)) return;
    const batch = this.#f.batch;
    // Rounded rectangles keep their shape, so the node's bounds clip them.
    const bounded = run.radius ? intersect(drawClip ?? { x, y, w, h }, { x, y, w, h }) : undefined;
    if (bounded) {
      if (bounded.w <= 0 || bounded.h <= 0) return;
      batch.setClip([bounded.x * d, bounded.y * d, bounded.w * d, bounded.h * d]);
    }
    if (batch.rects) batch.rects(run);
    else rectsOneByOne(batch, run);
    if (bounded) batch.setClip(drawClip ? [drawClip.x * d, drawClip.y * d, drawClip.w * d, drawClip.h * d] : undefined);
  }

  #line(
    node: HostNode,
    px: number,
    py: number,
    opacity: number,
    parent: Pick<Box, 'w' | 'h'> | undefined,
    parentScale: number,
    localScale: number,
    clip: Box | undefined,
  ) {
    const f = this.#f;
    const d = f.dpr;
    const p = node.props;
    if (!p.from || !p.to) return;
    if (this.#surface && !node.retained)
      node.shownLine = this.#armed ? { from: [...p.from], to: [...p.to] } : undefined;
    const sx = p.relative && parent ? parent.w : 1;
    const sy = p.relative && parent ? parent.h : 1;
    const start = (this.#surface && node.shownLine?.from) || p.from;
    const end = (this.#surface && node.shownLine?.to) || p.to;
    const from: readonly [number, number] = [start[0] * sx, start[1] * sy];
    const to: readonly [number, number] = [end[0] * sx, end[1] * sy];
    // Line endpoints are relative to the parent, not the primitive's empty Yoga box.
    const scale = parentScale * localScale;
    // Native scrolling measures with the empty renderer before deciding
    // which tiles to refresh. Keep its bounds on the exact same pose.
    if ((f.batch === emptyRenderer || f.batch === measureLayers) && !this.#surface) {
      const bounds = (node.strokeBounds ??= { x: 0, y: 0, w: 0, h: 0 });
      bounds.w = (Math.abs(to[0] - from[0]) + (p.width ?? 1.5)) * scale;
      bounds.h = (Math.abs(to[1] - from[1]) + (p.width ?? 1.5)) * scale;
      bounds.x = px + ((from[0] + to[0]) * parentScale - bounds.w) / 2;
      bounds.y = py + ((from[1] + to[1]) * parentScale - bounds.h) / 2;
      if (this.#layer) node.strokeBounds = layerBounds(this.#layer.matrix, bounds);
    }
    px += ((parentScale - scale) * (from[0] + to[0])) / 2;
    py += ((parentScale - scale) * (from[1] + to[1])) / 2;
    const c = this.#color(p.color ?? f.emphasisColor);
    const dash = (p.dash ?? 0) * d * scale;
    const speed = (p.speed ?? 0) * d;
    const time = this.#decorationTime;
    const loop = canLoop(f.batch, node) && time !== undefined && dash > 0 && speed;
    if (loop) {
      openEffect(f.batch, node, 'dash', this.#scale + ':' + dash + ':' + speed, () => ({
        property: 'dashOffset',
        target: Math.sign(speed) * dash,
        spec: dashSpec(dash, speed, time, this.#scale),
      }));
      f.batch.patch?.('dashOffset');
    } else if (time !== undefined && dash > 0 && speed) this.#markChanging();
    const [x0, y0, x1, y1] = [px + from[0] * scale, py + from[1] * scale, px + to[0] * scale, py + to[1] * scale];
    const around = ((p.width ?? 1.5) * scale) / 2 + 1 / d;
    if (
      !loop &&
      !this.#overlaps(
        clip,
        Math.min(x0, x1) - around,
        Math.min(y0, y1) - around,
        Math.max(x0, x1) + around,
        Math.max(y0, y1) + around,
      )
    )
      return;
    f.batch.line(
      x0 * d,
      y0 * d,
      x1 * d,
      y1 * d,
      (p.width ?? 1.5) * d * scale,
      [c[0] * opacity, c[1] * opacity, c[2] * opacity, c[3] * opacity],
      dash,
      loop || time === undefined || !(dash > 0) ? 0 : speed / (f.batch.shaderClock ? 1 : this.#scale),
    );
    if (loop) f.batch.closeLayer?.();
  }
}
