import { installScrollAccessors, type ScrollPart } from './scroll-part.ts';
import { TweenStore } from './motion/tween-store.ts';
import { HostedValues } from './motion/hosted-values.ts';
import { detachContent } from './presence/content.ts';
import { BatchRuns } from './text-batch.ts';
import { flattenSpans, sameShape, type FlatSpans, type SpanPaint } from './text-spans.ts';
import type { NativeTextProvider, NativeTextRun } from '../platform/contracts.ts';
// Host nodes: what the reconciler creates. Each node owns a Yoga node in
// lc_layout.wasm and keeps the last computed box; painting and hit-testing
// read those boxes. Style objects are diffed key-by-key so only changed
// properties cross into wasm.

import type { TimelineRegistry } from './timelines.ts';
import {
  ALIGN,
  DISPLAY,
  Edge,
  EnumProp,
  FLEX_DIRECTION,
  Gutter,
  JUSTIFY,
  LengthProp,
  NumberProp,
  OVERFLOW,
  POSITION,
  Unit,
  WRAP,
} from '../wasm/abi.ts';
import type { LayoutBackend as YogaLayout, Scheduler } from '../platform/contracts.ts';
import type { FontBook, TextStyle } from '../gfx/font.ts';
import { identitySlot, sameIdentity, type Identity } from './presence/identity.ts';
import type { Origin } from './presence/origin.ts';
import type { Phase, Pose, ShownColors } from './presence/motion.ts';
import type { AnyProps, Dim, HostType, LayoutStyle, TextStyleProp } from './types.ts';
import { detachScroll, interruptGlide } from '../scroll.ts';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RuntimeContext {
  commits?: import('./engine/commits.ts').CommitBridge;
  nativeText?: NativeTextProvider | undefined;
  layout: YogaLayout;
  fonts: FontBook;
  textScale: number;
  /** Changes that affect every node's paint without touching the tree (text scale). */
  epoch?: number;
  scheduler?: Scheduler;
  motionPreferences?: { readonly reducedMotion: boolean };
  timelines?: TimelineRegistry;
  presentedValues?: () => ReadonlyMap<number, number>;
  animatedValues?: import('./motion/values.ts').AnimatedValueSystem;
  /** Paint alone by default. A tree change also invalidates the layout and scroll-region lists. */
  invalidate(change?: 'layout' | 'tree'): void;
  /** Ask for a frame without discarding anything already prepared. */
  wake?(): void;
  onError?: (error: unknown) => void;
  nextNodeId?: number;
  /** Contact permitted to release momentum until another writer takes over. */
  pendingGlide?: { node: HostNode } | { interrupted?: Set<HostNode> };
  touchGlide?: import('../platform/touch-glide.ts').TouchGlide | undefined;
  exits?: Set<HostNode>;
  pendingBranches?: Set<HostNode>;
  nativeScrollSupported?: boolean;
  /** Whether regions coast after a touch drag unless they say otherwise. */
  touchMomentum?: boolean;
  hostPlacesLayers?: boolean;
  /** Draws text fields, where the canvas shows them. Returns the id of an image that fills the field. */
  fields?:
    { paint(node: HostNode, scale: number): string | undefined; image(node: HostNode): string | undefined } | undefined;
  hostedScrolls?: import('./motion/hosted-scrolls.ts').HostedScrolls | undefined;
  scrollPlaced?: (node: HostNode) => boolean;
}

export class TextInstance {
  text: string;
  parent: HostNode | undefined;
  constructor(text: string) {
    this.text = text;
  }
  setText(text: string) {
    this.text = text;
    this.parent?.textChanged();
  }
}

class TextPart {
  nativeRuns: (
    | {
        provider: NativeTextProvider;
        text: string;
        style: TextStyle;
        width: number;
        weight: number;
        selection: boolean;
        run: NativeTextRun;
      }
    | undefined
  )[] = [];
  measureId = 0;
  textCache = '';
  resolvedTextStyle: TextStyle | undefined;
  spans: { source: AnyProps['spans']; scale: number; flat: FlatSpans | undefined } | undefined;
}

export interface HostNode extends ScrollPart {}
export class HostNode {
  scrollPart?: ScrollPart;
  readonly #textPart?: TextPart;
  id: number;
  // Delayed host events belong to this mount, even when it revives a layer id.
  readonly semanticKey: number;
  loopLayers?: Map<string, number>;
  identity?: Identity;
  phase?: Phase;
  shown?: Pose;
  declare spareRects?: import('./presence/content.ts').RectSnapshot;
  declare shownLayout?: {
    box: Box;
    props: AnyProps;
    text: string;
    tweens: HostNode['tweens'];
    disabled: boolean;
    hidden: boolean;
    hoverT: number;
    pressT: number;
    focusT: number;
    viewport?: Pick<HostNode, 'scrollY' | 'overscrollY' | 'contentHeight' | 'thumb'>;
    revival?: Phase;
  };
  declare retainedDisabled?: boolean;
  rememberLayout(sample: HostNode = this) {
    const saved: NonNullable<HostNode['shownLayout']> = (this.shownLayout ??= {
      box: { ...sample.box },
      props: sample.props,
      text: sample.text,
      tweens: new TweenStore(),
      disabled: false,
      hidden: false,
      hoverT: 0,
      pressT: 0,
      focusT: 0,
    });
    // Measurement can already resume the inherited clocks, before a surface
    // attempt. Keep the pristine phase until its first accepted submission.
    saved.revival = sample !== this && this.phase ? { ...this.phase } : undefined;
    Object.assign(saved.box, sample.box);
    saved.props = sample.props;
    saved.text = sample.text;
    saved.disabled = sample.retainedDisabled ?? !!sample.props.disabled;
    // These are paint inputs, not the live focus, hover or capture owners.
    // They can advance during measurement, before a submit is attempted.
    saved.hidden = sample.hidden;
    saved.hoverT = sample.hoverT;
    saved.pressT = sample.pressT;
    saved.focusT = sample.focusT;
    if (sample.props.style?.overflow === 'scroll') {
      const viewport = (saved.viewport ??= { scrollY: 0, overscrollY: 0, contentHeight: 0 });
      viewport.scrollY = sample.scrollY;
      viewport.overscrollY = sample.overscrollY;
      viewport.contentHeight = sample.contentHeight;
      viewport.thumb = sample.thumb && Object.assign(viewport.thumb ?? {}, sample.thumb);
    } else saved.viewport = undefined;
    // Retargets replace the channel. Settling a running tween can also
    // mutate it in place, even during measurement. Preserve active clocks
    // by value, but share stable records and their immutable vectors.
    const backup = saved.tweens;
    for (const key of backup.keys()) if (!sample.tweens.has(key)) backup.delete(key);
    for (const [key, tween] of sample.tweens) {
      const held = backup.get(key);
      if (
        held === tween ||
        (held &&
          held.spec === tween.spec &&
          held.start === tween.start &&
          held.from === tween.from &&
          held.to === tween.to)
      )
        continue;
      backup.set(key, tween.spec || tween.from !== tween.to ? { ...tween } : tween);
    }
  }
  declare shownRects?: import('./presence/content.ts').RectSnapshot;
  declare shownLine?: Pick<import('./types.ts').LineProps, 'from' | 'to'>;
  /** Sampled interaction and timeline colors, before inherited opacity. */
  shownColors?: ShownColors;
  retainedTimeline?: ReturnType<TimelineRegistry['values']>;
  layoutX?: number;
  layoutY?: number;
  inMotion = false;
  get exiting() {
    return this.phase?.exit === true;
  }
  recoveringColor(key: 'background' | 'borderColor') {
    if (this.shownColors?.[key]) return true;
    // Only revived nodes skip mount timing. Keep empty wrappers off the tween lookup path.
    if (this.mountedAt !== -Infinity) return false;
    const fill = this.tweens.get(key);
    return !!(fill?.settleOnTarget && fill.spec);
  }
  retained = false;
  shownOrigin?: Origin;
  /** Retained nodes still paint but no longer own controls or application callbacks. */
  get unmounted() {
    return this.destroyed || this.retained;
  }
  // Only fork the child list on the first structural change after an
  // accepted paint. Moves retain their mount; actual removals immediately
  // detach controls and Yoga, keeping only a paintable branch until submit.
  declare private priorChildren?: Set<HostNode>;
  #rememberChildren(sample: HostNode) {
    this.priorChildren = new Set(sample.children.filter((c): c is HostNode => c instanceof HostNode));
    (this.ctx.pendingBranches ??= new Set()).add(this);
  }
  #beforeMutation() {
    if (this.shownLayout && !this.priorChildren) this.#rememberChildren(this);
  }
  #park() {
    // A detached rollback snapshot has no frame clock. Nested exits must
    // not pin command production either; reclaim their original phases
    // only if the branch becomes the selected presentation again.
    if (!this.ctx.exits?.size) return;
    this.ctx.exits.delete(this);
    for (const child of this.children) if (child instanceof HostNode && child.parent === this) child.#park();
  }
  releasePreviousChildren() {
    if (!this.priorChildren) return;
    this.ctx.pendingBranches?.delete(this);
    for (const child of this.priorChildren) if (!child.parent && child.retained) child.destroy();
    this.priorChildren = undefined;
  }
  // A keyed return can leave again before the host accepts it. Only the
  // selected presentation owns these retired children; an older snapshot
  // may still reference them, but must not free them on a successful retry.
  #claimPaint(parent: HostNode) {
    this.parent = parent;
    if (this.exiting) (this.ctx.exits ??= new Set()).add(this);
    for (const child of this.children) if (child instanceof HostNode) child.#claimPaint(this);
  }
  #retireChildren(samples?: ReadonlyMap<number, number>) {
    const prior = this.priorChildren;
    if (prior) {
      this.ctx.pendingBranches?.delete(this);
      this.priorChildren = undefined;
      for (const child of prior) {
        if (child.destroyed) prior.delete(child);
        else if (child.retained) child.#claimPaint(this);
      }
      for (const child of this.children) {
        if (child instanceof HostNode && prior.has(child)) continue;
        child.parent = undefined;
        if (child instanceof HostNode) child.destroy();
      }
      // Paint only. Do not put these children back in Yoga or React.
      this.children = Array.from(prior);
      for (const child of this.children) child.parent = this;
    }
    for (const child of this.children) if (child instanceof HostNode) child.#retire(samples);
  }
  #retire(samples = this.ctx.presentedValues?.()) {
    if (this.retained) return;
    this.retained = true;
    this.scrollSeek = undefined;
    interruptGlide(this);
    this.textSelection = undefined;
    this.props.batch?.detach(this);
    if (samples && this.ctx.animatedValues instanceof HostedValues) this.ctx.animatedValues.capture(this, samples);
    const current = this.ctx.timelines?.remove(this) ?? this.retainedTimeline;
    this.retainedTimeline = current;
    if (current?.background) (this.shownColors ??= {}).background = current.background;
    if (current && this.shown) {
      this.shown.opacity = current.opacity ?? this.shown.opacity;
      this.shown.translateX = current.translateX ?? this.shown.translateX;
      this.shown.translateY = current.translateY ?? this.shown.translateY;
      this.shown.scale = current.scale ?? this.shown.scale;
    }
    this.hovered = this.pressed = false;
    this.releaseEditor?.(false);
    detachScroll(this.props.scrollHandle, this);
    // A layout-effect commit can change or even replace the model again
    // before painting. Detach live resources first, then retain the last
    // accepted layout and paint inputs under the current exit declaration.
    if (this.shownLayout) {
      const { box, props, text, tweens, disabled } = this.shownLayout;
      this.tweens = tweens;
      this.retainedDisabled = disabled;
      this.#hidden = this.shownLayout.hidden;
      this.hoverT = this.shownLayout.hoverT;
      this.pressT = this.shownLayout.pressT;
      this.focusT = this.shownLayout.focusT;
      if (this.shownLayout.viewport) Object.assign(this, this.shownLayout.viewport);
      if (props !== this.props) {
        // Never transfer ownership of callbacks or controls between mounts.
        const paint = { ...this.props };
        for (const key of [
          'style',
          'zIndex',
          'layer',
          'scrollAxis',
          'scrollContent',
          'hoverStyle',
          'pressStyle',
          'progressBar',
          'progressRing',
          'fill',
          'fillColor',
          'rich',
          'spans',
          'nativeSelection',
          'src',
          'src2',
          'mix',
          'from',
          'to',
          'relative',
          'width',
          'color',
          'dash',
          'speed',
        ] as const)
          Object.assign(paint, { [key]: props[key] });
        this.props = paint;
      }
      if (this.#textPart) this.#textPart.textCache = text;
      this.box = box;
      this.shownLayout = undefined;
    }
    if (this.spareRects) this.spareRects = undefined;
    detachContent(this);
    this.#retireChildren(samples);
  }

  beginExit() {
    if (
      !this.parent ||
      this.parent.type === 'text' ||
      this.destroyed ||
      !this.props.exit ||
      !this.shown ||
      this.exiting
    )
      return false;
    // A pruned branch can retain old descendant samples for replay. Only
    // the last surface traversal determines whether they could be visible.
    for (let n: HostNode | undefined = this; n; n = n.parent) if (n.shownOrigin?.suppressed) return false;
    const parent = this.parent;
    this.ctx.layout.remove(parent.yoga, this.yoga);
    this.#retire();
    this.phase = { exit: true, from: { ...this.shown }, origin: this.shownOrigin };
    (this.ctx.exits ??= new Set()).add(this);
    this.#touch();
    this.ctx.invalidate('tree');
    return true;
  }
  #revive(child: HostNode) {
    if (!child.identity || !this.ctx.exits?.size) return;
    const old = this.children.find(
      (n): n is HostNode =>
        n instanceof HostNode && n.exiting && n.type === child.type && sameIdentity(child.identity, n.identity),
    );
    if (!old?.shown) return;
    this.#restore(child, old);
    if (child.priorChildren && !this.priorChildren?.has(old) && old.children.length) {
      // When the returning parent itself is withdrawn before its first
      // accepted frame, its previous descendants are still the painted ones.
      // Freeing the old Yoga node unlinks any remaining layout children;
      // a previous exit may already have detached them for painting.
      for (const c of old.children)
        if (c.parent === old) {
          c.parent = undefined;
          if (c instanceof HostNode) c.#park();
        }
      old.children.length = 0;
    }
    this.remove(old);
  }

  #restore(child: HostNode, old: HostNode, recovery = old.props.exit) {
    if (!old.shown || old.destroyed || old.hidden || old.props.style?.display === 'none') return;
    // Transfer presentation only. The replacement owns its own Yoga node,
    // props, input handlers, bindings, editor, text runs and scroll handles.
    // A retiring ancestor can still need the old branch after a rejected
    // return. Never advance its suspended clocks or mutate its placement.
    for (const [key, tween] of old.tweens) child.tweens.set(key, { ...tween });
    child.id = old.id;
    child.mountedAt = -Infinity;
    if (old.shownOrigin?.scroll?.anchorShift) child.anchorShift = old.shownOrigin.scroll.anchorShift;
    child.layoutX = old.layoutX;
    child.layoutY = old.layoutY;
    child.phase = { exit: false, from: { ...old.shown }, moveAt: old.exiting ? old.phase?.moveAt : undefined };
    child.shown = { ...old.shown };
    const origin = old.shownOrigin;
    child.shownOrigin = origin && {
      ...origin,
      line: origin.line && { ...origin.line },
      scroll: origin.scroll && { ...origin.scroll },
    };
    child.shownLine = old.shownLine;
    child.shownRects = old.shownRects;
    if (child.batchRuns && old.batchRuns) {
      child.batchRuns.shown = old.batchRuns.shown;
      child.batchRuns.owned = old.batchRuns.owned;
    }
    // The old hover/press/focus clocks belong to controls which have left.
    // Keep model tweens; the first new sample identifies any remaining gap.
    for (const key of ['blend:hover', 'blend:press', 'blend:focus']) child.tweens.delete(key);
    child.shownColors = old.shownColors && { ...old.shownColors };
    if (recovery) child.phase.recovery = { owner: recovery, colors: old.shownColors };
    child.rememberLayout(old);
    if (old.children.length || child.children.length) child.#rememberChildren(old);
    if (!old.children.length || !child.children.length) return;

    // Each host parent is a separate React key scope. Index the slots so a
    // reversed list doesn't scan all previous siblings once per child.
    const siblings = new Map<string, HostNode[]>();
    for (const previous of old.children) {
      if (!(previous instanceof HostNode) || !previous.identity) continue;
      const key = identitySlot(previous.identity);
      const group = siblings.get(key);
      if (group) group.push(previous);
      else siblings.set(key, [previous]);
    }
    for (const next of child.children) {
      if (!(next instanceof HostNode) || !next.identity) continue;
      const key = identitySlot(next.identity);
      // A retiring wrapper and its replacement can share the same slot.
      const group = siblings.get(key);
      if (!group) continue;
      const matches = group.filter((n) => n.type === next.type && sameIdentity(n.identity, next.identity));
      const [previous] = matches;
      if (!previous || matches.length !== 1) continue;
      group.splice(group.indexOf(previous), 1);
      this.#restore(next, previous, previous.exiting ? previous.props.exit : recovery);
    }
  }
  readonly type: HostType;
  readonly yoga: number;
  readonly ctx: RuntimeContext;
  props: AnyProps;
  parent: HostNode | undefined;
  children: (HostNode | TextInstance)[] = [];
  #hidden = false;
  get hidden() {
    return this.#hidden;
  }
  set hidden(value: boolean) {
    if (value === this.#hidden) return;
    this.#hidden = value;
    if (value) {
      interruptGlide(this);
      this.#cancelSeeks();
    }
    this.#touch();
  }
  // React hides only the root of an Activity branch. Revoke destinations
  // during the mutation, even if the branch reappears before another frame.
  #cancelSeeks() {
    this.scrollSeek = undefined;
    for (const child of this.children) if (child instanceof HostNode) child.#cancelSeeks();
  }
  destroyed = false;

  // Layout (relative to parent) and last painted absolute box (CSS px).
  box: Box = { x: 0, y: 0, w: 0, h: 0 };
  abs: Box = { x: 0, y: 0, w: 0, h: 0 };
  clip: Box | undefined;
  /** Nearest retained layer and this node's box in its CSS coordinate system. */
  hitLayer: number | undefined;
  /** An opened layer owns the submitted local-to-surface transform, including on replay. */
  layerMatrix: import('../platform/layer-geometry.ts').LayerTransform | undefined;
  layerBox: Box | undefined;
  /** The space this node's own layer had when last painted. */
  declare paintedLayer?: import('./presence/origin.ts').PaintedLayer;
  declare strokeBounds?: Box;
  /** Final inherited opacity shared with native editors. */
  paintedOpacity = 1;
  /** Inherited scale, even when both layout dimensions are zero. */
  paintedScale = 1;
  /** Root-owned read-only text selection, expressed in the shaped display string. */
  #textSelection?: readonly [number, number];
  get textSelection() {
    return this.#textSelection;
  }
  set textSelection(range: readonly [number, number] | undefined) {
    const previous = this.#textSelection;
    if (previous?.[0] === range?.[0] && previous?.[1] === range?.[1]) return;
    this.#textSelection = range;
    this.reusablePaint = undefined;
    // Portable recordings must walk the changed branch. Native tiles track the
    // selection range independently so this does not evict the whole region.
    this.repaint();
  }
  reusablePaint?: import('./reusable-paint.ts').ReusablePaint;
  /** Ends editing. A field on its way out keeps its picture until it is destroyed. */
  releaseEditor?: (destroyed: boolean) => void;

  // Interaction & animation state, owned by the painter/input system.
  #hovered = false;
  get hovered() {
    return this.#hovered;
  }
  set hovered(value: boolean) {
    if (value === this.#hovered) return;
    this.#hovered = value;
    this.repaint();
  }
  declare pointerHeld?: boolean;
  #pressed = false;
  get pressed() {
    return this.#pressed;
  }
  set pressed(value: boolean) {
    if (value === this.#pressed) return;
    this.#pressed = value;
    this.repaint();
  }
  #focused = false;
  get focused() {
    return this.#focused;
  }
  set focused(value: boolean) {
    if (value === this.#focused) return;
    this.#focused = value;
    this.repaint();
  }
  /** Moves whenever this node or anything below it changes (props, children, text). */
  revision = 0;
  /** Moves whenever this node's own props change (ancestors' styles can reach descendants' paint). */
  propsRevision = 0;
  mountedAt: number;
  transactions?: Map<string, import('./motion/transition-spec.ts').TransitionSpec>;
  tweens = new TweenStore();
  hoverT = 0;
  pressT = 0;
  focusT = 0;

  /** The shaped texts of a TextBatch. */
  readonly batchRuns: BatchRuns | undefined;
  needsPaint = true;
  /** Dirty only the path that could otherwise replay this node. */
  repaint() {
    for (let node: HostNode | undefined = this; node && !node.needsPaint; node = node.parent) node.needsPaint = true;
  }

  constructor(type: HostType, props: AnyProps, ctx: RuntimeContext) {
    validateSemantics(props);
    this.id = ctx.nextNodeId = (ctx.nextNodeId ?? 0) + 1;
    this.semanticKey = this.id;
    this.type = type;
    this.ctx = ctx;
    this.mountedAt = ctx.scheduler?.now() ?? performance.now();
    this.props = props;
    if (type === 'texts') {
      if (!ctx.nativeText) throw new Error('TextBatch requires native text');
      this.batchRuns = new BatchRuns();
    }
    this.yoga = ctx.layout.create();
    if (type === 'line') {
      ctx.layout.setEnum(this.yoga, EnumProp.PositionType, POSITION.absolute);
    }
    applyLayout(ctx.layout, this.yoga, {}, layoutOf(props));
    if (type === 'text') {
      this.#textPart = new TextPart();
      this.#textPart.measureId = ctx.layout.setMeasure(this.yoga, (width) => {
        const shaped = this.nativeShape(width, 0) ?? this.shape(width);
        return [shaped.width, shaped.height];
      });
      this.#textPart.textCache = textOf(this);
      this.#flatSpans();
    }
  }

  get text(): string {
    return this.#textPart?.textCache ?? '';
  }

  #flatSpans(): FlatSpans | undefined {
    if (!this.#textPart) return;
    const source = this.props.spans;
    const scale = this.ctx.textScale;
    const known = this.#textPart.spans;
    if (known?.source === source && known?.scale === scale) return known.flat;
    let flat = source?.length ? flattenSpans(source, scale, Boolean(this.ctx.nativeText)) : undefined;
    if (flat && this.ctx.nativeText && !this.ctx.nativeText.shapeSpans)
      throw new Error('Text spans require native shapeSpans or atlas text');
    // New colors alone keep the shaped text.
    if (flat && known?.flat && sameShape(flat, known.flat)) flat = { ...flat, shape: known.flat.shape };
    this.#textPart.spans = { source, scale, flat };
    return flat;
  }
  /** How to paint the shaped spans, by index. */
  spanPaint(): readonly SpanPaint[] | undefined {
    return this.#flatSpans()?.paint;
  }

  /** Text style resolved for the font book. */
  textStyle(): TextStyle {
    const spans = this.#flatSpans()?.shape;
    const s = (this.props.style ?? {}) as TextStyleProp;
    const cache = this.#textPart ?? this.batchRuns;
    const previous = cache?.resolvedTextStyle;
    const wrap = this.ctx.nativeText ? undefined : s.textWrap;
    const font = s.fontFamily ?? (this.ctx.nativeText ? '' : this.ctx.fonts.defaultName);
    const size = (s.fontSize ?? 16) * this.ctx.textScale;
    if (
      previous &&
      previous.font === font &&
      previous.size === size &&
      previous.kerning === (s.fontKerning !== 'none') &&
      previous.lineHeight === (s.lineHeight ?? 1) &&
      previous.tracking === (s.letterSpacing ?? 0) &&
      previous.align === (s.textAlign ?? 'left') &&
      previous.upper === (s.textTransform === 'uppercase') &&
      previous.rich === Boolean(this.props.rich) &&
      previous.wrap === wrap &&
      previous.maxLines === s.maxLines &&
      previous.ellipsis === (s.textOverflow === 'ellipsis') &&
      previous.spans === spans
    )
      return previous;
    const style: TextStyle = {
      font,
      kerning: s.fontKerning !== 'none',
      size,
      lineHeight: s.lineHeight ?? 1,
      tracking: s.letterSpacing ?? 0,
      align: s.textAlign ?? 'left',
      upper: s.textTransform === 'uppercase',
      rich: Boolean(this.props.rich),
      ...(wrap !== undefined ? { wrap } : {}),
      ...(s.maxLines !== undefined ? { maxLines: s.maxLines } : {}),
      ellipsis: s.textOverflow === 'ellipsis',
      ...(spans ? { spans } : {}),
    };
    if (cache) cache.resolvedTextStyle = style;
    return style;
  }

  /** Only the current paint slot is stable across independent layout probes. */
  plainNativePaintRun(): NativeTextRun | undefined {
    const entry = this.#textPart?.nativeRuns[1];
    if (
      entry &&
      entry.provider === this.ctx.nativeText &&
      entry.text === this.text &&
      entry.width === this.box.w &&
      entry.weight === 0 &&
      !entry.selection &&
      entry.style === this.textStyle()
    )
      return entry.run;
  }

  nativeShape(width: number, slot: 0 | 1): NativeTextRun | undefined {
    const provider = this.ctx.nativeText;
    if (!provider || !this.#textPart) return;
    const text = this.#textPart.textCache;
    const style = this.textStyle();
    const weight = (this.props.style as TextStyleProp | undefined)?.weight ?? 0;
    const selection = this.props.nativeSelection !== undefined;
    if (selection) width = Infinity;
    const cached = this.#textPart.nativeRuns.find(
      (entry) =>
        entry &&
        entry.provider === provider &&
        entry.text === text &&
        entry.style === style &&
        entry.width === width &&
        entry.weight === weight &&
        entry.selection === selection,
    );
    if (cached) {
      // A measurement used for painting must survive subsequent width probes.
      // The recorded frame can replay even when the final layout is unchanged.
      if (slot === 1 && cached !== this.#textPart.nativeRuns[1]) {
        this.#textPart.nativeRuns[0] = this.#textPart.nativeRuns[1];
        this.#textPart.nativeRuns[1] = cached;
      }
      return cached.run;
    }
    const run =
      style.spans && provider.shapeSpans
        ? provider.shapeSpans(text, style, width, weight, selection)
        : provider.shape(text, style, width, weight, selection);
    if (style.spans && !Array.isArray(run.runs)) {
      provider.release(run.id);
      throw new Error('Native shapeSpans must return paragraph fragments');
    }
    const previous = this.#textPart.nativeRuns[slot];
    this.#textPart.nativeRuns[slot] = { provider, text, style, width, weight, selection, run };
    if (previous) {
      previous.provider.release(previous.run.id);
    }
    return run;
  }

  shape(width: number) {
    return this.ctx.fonts.shape(this.text, this.textStyle(), width);
  }

  // ── Tree ───────────────────────────────────────────────────────────────────

  append(child: HostNode | TextInstance) {
    this.insert(child, undefined);
  }

  insert(child: HostNode | TextInstance, before: HostNode | TextInstance | undefined) {
    this.#beforeMutation();
    if (child.parent) child.parent.remove(child, false);
    else if (child instanceof HostNode) this.#revive(child);
    const index = before ? this.children.indexOf(before) : -1;
    if (index >= 0) this.children.splice(index, 0, child);
    else this.children.push(child);
    child.parent = this;
    if (child instanceof HostNode) {
      // Yoga only knows host nodes; text instances live inside <text>.
      const yogaIndex = this.children
        .slice(0, index >= 0 ? index : this.children.length - 1)
        .filter((c) => c instanceof HostNode && !c.exiting).length;
      if (this.type !== 'text') this.ctx.layout.insert(this.yoga, child.yoga, yogaIndex);
    } else {
      this.textChanged();
    }
    this.#touch();
    this.ctx.invalidate(child instanceof HostNode ? 'tree' : undefined);
  }

  remove(child: HostNode | TextInstance, destroy: boolean | 'completed' = true) {
    const i = this.children.indexOf(child);
    if (i < 0) return;
    if (destroy === 'completed' && child instanceof HostNode) this.priorChildren?.delete(child);
    else this.#beforeMutation();
    this.children.splice(i, 1);
    child.parent = undefined;
    if (child instanceof HostNode) {
      if (!child.exiting && this.type !== 'text') this.ctx.layout.remove(this.yoga, child.yoga);
      if (destroy) {
        if (this.priorChildren?.has(child)) {
          child.#retire();
          child.#park();
        } else child.destroy();
      }
    } else {
      this.textChanged();
    }
    this.#touch();
    this.ctx.invalidate(child instanceof HostNode ? 'tree' : undefined);
  }

  /** Mark this subtree changed: its revision and every ancestor's move. */
  #touch() {
    this.repaint();
    for (let n: HostNode | undefined = this; n; n = n.parent) n.revision++;
  }

  update(next: AnyProps) {
    validateSemantics(next);
    const prev = this.props;
    if (prev.progressRing && next.progressRing?.value === undefined) this.tweens.delete('progressRing');
    if (prev.progressBar && next.progressBar?.value === undefined) this.tweens.delete('progressBar');
    if (prev.scrollHandle !== next.scrollHandle || next.style?.overflow !== 'scroll')
      detachScroll(prev.scrollHandle, this);
    if (this.type === 'texts' && prev.batch !== next.batch) prev.batch?.detach(this);
    this.reusablePaint = undefined;
    this.props = next;
    if (next.style?.display === 'none' && prev.style?.display !== 'none') this.#cancelSeeks();
    if (
      this.scrollSeek &&
      (!next.smoothScrollSteps ||
        next.disabled ||
        next.style?.overflow !== 'scroll' ||
        next.scrollMode !== prev.scrollMode ||
        next.scrollHandle !== prev.scrollHandle)
    )
      this.scrollSeek = undefined;
    const turned = (prev.scrollAxis === 'horizontal') !== (next.scrollAxis === 'horizontal');
    const scrollChanged = turned || (prev.style?.overflow === 'scroll') !== (next.style?.overflow === 'scroll');
    if (scrollChanged) {
      if (turned) {
        interruptGlide(this);
        this.scrollSeek = undefined;
        this.scrollY = 0;
      }
      this.hiddenScrollOffset = undefined;
      this.elastic = undefined;
      this.overscrollY = 0;
    }
    let layoutChanged = applyLayout(this.ctx.layout, this.yoga, layoutOf(prev), layoutOf(next));
    if (this.#textPart) {
      const before = this.#textPart.textCache;
      const spans = this.#textPart.spans?.flat;
      this.#textPart.textCache = textOf(this);
      if (
        before !== this.#textPart.textCache ||
        textStyleChanged(prev, next) ||
        this.#flatSpans()?.shape !== spans?.shape
      ) {
        this.ctx.layout.markDirty(this.yoga);
        layoutChanged = true;
      }
    }
    // A re-render that only recreates callbacks or equal style objects changes no pixels.
    if (layoutChanged || !samePaint(prev, next, this.type)) {
      this.propsRevision++;
      this.#touch();
    }
    this.ctx.invalidate(scrollChanged ? 'tree' : layoutChanged ? 'layout' : undefined);
  }

  textChanged() {
    if (!this.#textPart) return;
    this.#textPart.textCache = textOf(this);
    this.ctx.layout.markDirty(this.yoga);
    this.#touch();
    this.ctx.invalidate('layout');
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.scrollSeek = undefined;
    interruptGlide(this);
    this.releasePreviousChildren();
    if (this.#textPart) {
      for (const entry of this.#textPart.nativeRuns) if (entry) entry.provider.release(entry.run.id);
      this.#textPart.nativeRuns.length = 0;
    }
    this.batchRuns?.release(this.ctx.nativeText);
    if (this.shownRects) this.shownRects = undefined;
    if (this.spareRects) this.spareRects = undefined;
    if (this.shownLayout) this.shownLayout = undefined;
    if (!this.retained) {
      this.props.batch?.detach(this);
      detachScroll(this.props.scrollHandle, this);
    }
    this.ctx.exits?.delete(this);
    this.ctx.timelines?.remove(this);
    this.releaseEditor?.(true);
    for (const c of this.children) {
      if (c.parent !== this) continue;
      c.parent = undefined;
      if (c instanceof HostNode) c.destroy();
    }
    this.children.length = 0;
    if (this.#textPart?.measureId) this.ctx.layout.releaseMeasure(this.#textPart.measureId);
    this.ctx.layout.free(this.yoga);
  }

  /** Children sorted for painting (stable by zIndex). */
  paintOrder(): HostNode[] {
    const nodes = this.children.filter((c): c is HostNode => c instanceof HostNode);
    if (!nodes.some((n) => n.props.zIndex)) return nodes;
    return nodes
      .map((n, i) => [n, i] as const)
      .sort((a, b) => (a[0].props.zIndex ?? 0) - (b[0].props.zIndex ?? 0) || a[1] - b[1])
      .map(([n]) => n);
  }
}

installScrollAccessors(HostNode.prototype);

// The painter and input lists retain nodes, not callbacks. A changed handler identity
// is harmless, but adding or removing a handler changes hit testing.
function samePaint(prev: AnyProps, next: AnyProps, type: HostType) {
  const a = prev as Record<string, unknown>,
    b = next as Record<string, unknown>;
  for (const key in a) if (!(key in b) && (key !== 'children' || type === 'text')) return false;
  for (const key in b) {
    if (key === 'children' && type !== 'text') continue;
    if (typeof a[key] === 'function' && typeof b[key] === 'function') continue;
    const depth =
      key === 'style' || key === 'hoverStyle' || key === 'pressStyle'
        ? 2
        : key === 'spans'
          ? 4
          : key === 'from' || key === 'to' || key === 'scrollContent'
            ? 1
            : 0;
    if (!sameValue(a[key], b[key], depth)) return false;
  }
  return true;
}

// Only inspect shallow, immutable style data (including nested glow and color pairs),
// never arbitrary application objects, refs, or React children.
function sameValue(a: unknown, b: unknown, depth: number): boolean {
  if (Object.is(a, b)) return true;
  if (!depth || !a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const prototype: unknown = Object.getPrototypeOf(a);
  if ((prototype !== Object.prototype && prototype !== Array.prototype) || prototype !== Object.getPrototypeOf(b))
    return false;
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>;
  if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
  for (const key in x) if (!(key in y)) return false;
  for (const key in y) if (!(key in x) || !sameValue(x[key], y[key], depth - 1)) return false;
  return true;
}

function textOf(node: HostNode): string {
  const c = node.props.children;
  if (typeof c === 'string' || typeof c === 'number') return String(c);
  return node.children.map((ch) => (ch instanceof TextInstance ? ch.text : '')).join('');
}

function sameFamily(a: TextStyleProp['fontFamily'], b: TextStyleProp['fontFamily']) {
  return (
    a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((font, i) => font === b[i]))
  );
}

function textStyleChanged(a: AnyProps, b: AnyProps) {
  const sa = (a.style ?? {}) as TextStyleProp;
  const sb = (b.style ?? {}) as TextStyleProp;
  return (
    sa.weight !== sb.weight ||
    !!a.nativeSelection !== !!b.nativeSelection ||
    !sameFamily(sa.fontFamily, sb.fontFamily) ||
    sa.fontKerning !== sb.fontKerning ||
    sa.fontSize !== sb.fontSize ||
    sa.lineHeight !== sb.lineHeight ||
    sa.letterSpacing !== sb.letterSpacing ||
    sa.textTransform !== sb.textTransform ||
    sa.maxLines !== sb.maxLines ||
    sa.textWrap !== sb.textWrap ||
    sa.textOverflow !== sb.textOverflow ||
    sa.textAlign !== sb.textAlign ||
    a.rich !== b.rich
  );
}

// ── Style → Yoga ─────────────────────────────────────────────────────────────

const LAYOUT_KEYS = new Set<keyof LayoutStyle>([
  'display',
  'position',
  'flexDirection',
  'justifyContent',
  'alignItems',
  'alignSelf',
  'alignContent',
  'flexWrap',
  'overflow',
  'flex',
  'flexGrow',
  'flexShrink',
  'flexBasis',
  'aspectRatio',
  'width',
  'height',
  'minWidth',
  'minHeight',
  'maxWidth',
  'maxHeight',
  'top',
  'left',
  'right',
  'bottom',
  'margin',
  'marginX',
  'marginY',
  'marginTop',
  'marginBottom',
  'marginLeft',
  'marginRight',
  'padding',
  'paddingX',
  'paddingY',
  'paddingTop',
  'paddingBottom',
  'paddingLeft',
  'paddingRight',
  'gap',
  'rowGap',
  'columnGap',
]);

function layoutOf(props: AnyProps): LayoutStyle {
  const style = (props.style ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key in style) if (LAYOUT_KEYS.has(key as keyof LayoutStyle)) out[key] = style[key];
  return out as LayoutStyle;
}

function dim(v: Dim | undefined): [number, number] {
  if (v === undefined) return [NaN, Unit.Undefined];
  if (v === 'auto') return [NaN, Unit.Auto];
  if (typeof v === 'string') return [parseFloat(v), Unit.Percent];
  return [v, Unit.Point];
}

const EDGE_PROPS: [keyof LayoutStyle, number, number][] = [
  ['top', LengthProp.Position, Edge.Top],
  ['left', LengthProp.Position, Edge.Left],
  ['right', LengthProp.Position, Edge.Right],
  ['bottom', LengthProp.Position, Edge.Bottom],
  ['margin', LengthProp.Margin, Edge.All],
  ['marginX', LengthProp.Margin, Edge.Horizontal],
  ['marginY', LengthProp.Margin, Edge.Vertical],
  ['marginTop', LengthProp.Margin, Edge.Top],
  ['marginBottom', LengthProp.Margin, Edge.Bottom],
  ['marginLeft', LengthProp.Margin, Edge.Left],
  ['marginRight', LengthProp.Margin, Edge.Right],
  ['padding', LengthProp.Padding, Edge.All],
  ['paddingX', LengthProp.Padding, Edge.Horizontal],
  ['paddingY', LengthProp.Padding, Edge.Vertical],
  ['paddingTop', LengthProp.Padding, Edge.Top],
  ['paddingBottom', LengthProp.Padding, Edge.Bottom],
  ['paddingLeft', LengthProp.Padding, Edge.Left],
  ['paddingRight', LengthProp.Padding, Edge.Right],
];

const SIZE_PROPS: [keyof LayoutStyle, number][] = [
  ['width', LengthProp.Width],
  ['height', LengthProp.Height],
  ['minWidth', LengthProp.MinWidth],
  ['minHeight', LengthProp.MinHeight],
  ['maxWidth', LengthProp.MaxWidth],
  ['maxHeight', LengthProp.MaxHeight],
  ['flexBasis', LengthProp.FlexBasis],
];

function applyLayout(y: YogaLayout, n: number, prev: LayoutStyle, next: LayoutStyle) {
  let dirty = false;
  const changed = (k: keyof LayoutStyle) => {
    if (prev[k] === next[k]) return false;
    dirty = true;
    return true;
  };
  const en = (k: keyof LayoutStyle, prop: number, table: Record<string, number>, fallback: string) => {
    if (changed(k)) y.setEnum(n, prop, table[(next[k] as string | undefined) ?? fallback] ?? 0);
  };
  en('display', EnumProp.Display, DISPLAY, 'flex');
  en('position', EnumProp.PositionType, POSITION, 'relative');
  en('flexDirection', EnumProp.FlexDirection, FLEX_DIRECTION, 'column');
  en('justifyContent', EnumProp.JustifyContent, JUSTIFY, 'flex-start');
  en('alignItems', EnumProp.AlignItems, ALIGN, 'stretch');
  en('alignSelf', EnumProp.AlignSelf, ALIGN, 'auto');
  en('alignContent', EnumProp.AlignContent, ALIGN, 'flex-start');
  en('flexWrap', EnumProp.FlexWrap, WRAP, 'nowrap');
  en('overflow', EnumProp.Overflow, OVERFLOW, 'visible');

  const num = (k: keyof LayoutStyle, prop: number, fallback: number) => {
    if (changed(k)) y.setNumber(n, prop, (next[k] as number | undefined) ?? fallback);
  };
  num('flex', NumberProp.Flex, NaN);
  num('flexGrow', NumberProp.FlexGrow, 0);
  num('flexShrink', NumberProp.FlexShrink, 0);
  num('aspectRatio', NumberProp.AspectRatio, NaN);

  for (const [k, prop] of SIZE_PROPS) {
    if (!changed(k)) continue;
    const [v, u] = dim(next[k] as Dim | undefined);
    y.setLength(n, prop, 0, v, u);
  }
  for (const [k, prop, edge] of EDGE_PROPS) {
    if (!changed(k)) continue;
    const [v, u] = dim(next[k] as Dim | undefined);
    y.setLength(n, prop, edge, v, u);
  }
  for (const [k, gutter] of [
    ['gap', Gutter.All],
    ['rowGap', Gutter.Row],
    ['columnGap', Gutter.Column],
  ] as const) {
    if (!changed(k)) continue;
    const v = next[k];
    y.setLength(n, LengthProp.Gap, gutter, v ?? NaN, v === undefined ? Unit.Undefined : Unit.Point);
  }
  return dirty;
}

export function validateSemantics({
  role,
  level,
  href,
  onPress,
  style,
}: {
  role?: string;
  level?: number;
  href?: string;
  onPress?: unknown;
  style?: { overflow?: string };
}) {
  if ((role === 'link' || role === 'heading') && style?.overflow === 'scroll')
    throw new Error('Place links and headings inside a scroll region, not on the region itself');
  if (role === 'heading') {
    if (onPress !== undefined) throw new Error('A heading cannot have onPress');
    if (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > 6)
      throw new Error('A heading requires a level from 1 to 6');
  } else if (level !== undefined) throw new Error('Only a heading accepts level');
  if (role === 'link') {
    // Reject controls before checking schemes: URL parsers can strip embedded tabs and newlines.
    if (
      typeof href !== 'string' ||
      !href.trim() ||
      href !== href.trim() ||
      Array.from(href).some((c) => c.charCodeAt(0) < 32) ||
      (/^[^/?#]*:/.test(href) && !/^https?:/i.test(href))
    )
      throw new Error('A link requires a relative, HTTP or HTTPS href');
  } else if (href !== undefined) throw new Error('Only a link accepts href');
}
