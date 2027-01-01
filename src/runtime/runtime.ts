import { HostedScrolls } from './motion/hosted-scrolls.ts';
import type { HostedTransitions } from './motion/hosted-transitions.ts';
import { HostedValues } from './motion/hosted-values.ts';
import { commitMirror, type MirroredLayout } from './engine/mirror.ts';
import { drawTime } from './motion/effects.ts';
import { MotionPreferences } from './motion-preferences.ts';
// UiRuntime: per-frame glue between React's host tree, Yoga and the painter.

import type { FrameObserver, ReactWork } from './observer.ts';
import { ReactTrace } from './react-profile.ts';
import * as React from 'react';
import { TimelineRegistry } from './timelines.ts';
import type { ReactNode } from 'react';
import { animationScale, motionDefaults } from './motion/transition-spec.ts';
import { AnimatedValue } from './motion/animated-value.ts';
import { AnimatedValueSystem } from './motion/values.ts';
import type {
  RenderContext,
  ImageProvider,
  LayoutBackend,
  InputDriver,
  RuntimeDependencies,
} from '../platform/contracts.ts';
import type { FontBook } from '../gfx/font.ts';
import { HostNode, type RuntimeContext } from './nodes.ts';
import { LayoutReadback } from './layout-readback.ts';
import { Painter, type PaintFrame } from './paint.ts';
import { createUiRoot, type UiRoot } from './reconciler.ts';
import type { FrameProfile } from './profile.ts';
import { FrameSignal } from './frame-requests.ts';
import { advanceSeek } from '../platform/scroll-steps.ts';
import {
  updateScroll,
  prepareScroll,
  finishScrollFrame,
  hasMeasuredWindow,
  hasPendingScroll,
  stepOverscroll,
} from '../scroll.ts';
import type { ScrollPresentation } from './presentation.ts';

export class UiRuntime {
  readonly ctx: RuntimeContext;
  readonly input: InputDriver;
  readonly #root: UiRoot;
  readonly #painter = new Painter();
  readonly #layout: LayoutBackend;
  readonly #presentation?: ScrollPresentation;
  readonly #readback = new LayoutReadback();
  #size = [0, 0];
  #presentedSize = this.#size;
  #scale = 0;
  #revision = 0;
  transitions?: HostedTransitions;
  readonly #values: AnimatedValueSystem;
  #layoutDirty = true;
  #layoutVersion = 0;
  #treeDirty = true;
  #nodes: HostNode[] = [];
  #scrollNodes: HostNode[] = [];
  #windowDepth = 0;
  blends?: import('./motion/hosted-blends.ts').HostedBlends;
  selectionColor?: string;
  theme = { focusRing: '#90b4ff', textColor: '#edf2ff', emphasisColor: '#90b4ff' };
  readonly preferences = new MotionPreferences();
  get motion() {
    return this.preferences.motion;
  }
  get reducedMotion() {
    return this.preferences.reducedMotion;
  }

  readonly frames = new FrameSignal();
  #destroyed = false;
  #observer: FrameObserver | undefined;
  readonly #scheduler: RuntimeDependencies['scheduler'];
  constructor(options: RuntimeDependencies) {
    this.#observer = options.observer;
    this.#scheduler = options.scheduler;
    this.#profilesReact = options.observer?.react ?? false;
    this.#layout = options.layout;
    this.#presentation = options.presentation;
    const now = () => options.scheduler.now();
    this.#values = options.sendValues ? new HostedValues(now, options.sendValues) : new AnimatedValueSystem(now);
    this.#values.wake = this.frames.request;
    this.#values.reducedMotion = () => this.reducedMotion;
    this.#values.defaults = () => motionDefaults(this.motion);
    this.#values.animationScale = () => (this.motion ? animationScale(this.motion) : 1);
    this.ctx = {
      animatedValues: this.#values,
      layout: options.layout,
      fonts: options.fonts,
      textScale: 1,
      motionPreferences: this.preferences,
      epoch: 0,
      scheduler: options.scheduler,
      timelines: new TimelineRegistry(
        () => this.reducedMotion,
        () => this.motion,
        (callback) => options.scheduler.microtask(callback),
        this.frames.request,
      ),
      invalidate: (change) => {
        if (change) this.#layoutDirty = true;
        if (change === 'tree') this.#treeDirty = true;
        this.#revision++;
        this.frames.request();
      },
      wake: this.frames.request,
      nativeText: options.nativeText,
      onError: options.onError,
      nativeScrollSupported: Boolean(options.presentation),
    };
    const mirror = (options.layout as MirroredLayout)[commitMirror];
    if (mirror) this.ctx.commits = mirror;
    this.#root = createUiRoot(this.ctx);
    try {
      this.input = options.input(this.#painter, (callback) => this.#root.flushSync(callback));
    } catch (error) {
      this.#root.destroy();
      throw error;
    }
  }

  /** Nodes visited in paint order, starting with the root viewport. */
  get paintedNodes(): readonly HostNode[] {
    return this.#painter.visible;
  }

  inspectReactCaches() {
    return this.#root.inspectReactCaches();
  }

  /** Development aid: the host tree with computed boxes. */
  dump(): unknown {
    const walk = (n: HostNode): unknown => ({
      t: n.type,
      text: n.type === 'text' ? n.text.slice(0, 24) : undefined,
      box: [n.box.x, n.box.y, n.box.w, n.box.h].map((v) => Math.round(v * 10) / 10),
      c: n.children.filter((c): c is HostNode => c instanceof HostNode).map(walk),
    });
    return walk(this.#root.root);
  }

  #updates = 0;
  readonly #profilesReact: boolean;
  /** React's profiler answered: mounting always calls it, unless React was built without it. */
  #reactMeasured = false;
  #reactMs = 0;
  #commits = 0;

  get revision() {
    return this.#revision;
  }

  // Held or resting thumbs are static. A fade is not optional maintenance.
  needsThumbPaint(now: number) {
    return this.#painter.needsThumbPaint(now);
  }

  canRetain(stableImages: boolean) {
    if (
      this.ctx.timelines?.busy() ||
      !this.#layout.canReuseLayout ||
      this.#layoutDirty ||
      this.#root.root.needsPaint ||
      this.#values.animating ||
      !this.#painter.canRetain(stableImages)
    )
      return false;
    if (this.ctx.touchGlide) return false;
    if (this.#presentation && this.#presentation.moved?.() !== false) return false;
    for (const node of this.#scrollNodes) {
      if (node.scrollSeek || node.overscrollY || node.scrollY !== node.paintedScrollY) return false;
      if (node.props.scrollHandle && hasPendingScroll(node.props.scrollHandle)) return false;
      if (node.scrollSnapshot?.mode !== (node.scrollDriver ? 'native' : 'canvas')) return false;
    }
    return true;
  }

  /** How long until a scroll thumb fades: zero while one does, and infinite when none will. */
  fadesIn(now: number) {
    return this.#painter.fadesIn(now);
  }

  /** Whether what the last frame drew keeps changing without another update. Scroll thumbs are in `fadesIn()`. */
  get moving(): boolean {
    return (
      this.#painter.moving ||
      this.#values.animating ||
      !!this.ctx.timelines?.busy() ||
      !!this.ctx.touchGlide ||
      !!this.ctx.exits?.size ||
      this.#scrollNodes.some(
        ({ scrollSeek, overscrollY, props: { scrollHandle } }) =>
          scrollSeek || overscrollY || (scrollHandle && hasPendingScroll(scrollHandle)),
      )
    );
  }

  repaintAll() {
    this.#painter.invalidateRecording();
  }

  render(element: ReactNode) {
    if (!this.#profilesReact) return this.#root.render(element);
    this.#root.render(
      React.createElement(
        ReactTrace.Provider,
        { value: this.#recordRender },
        React.createElement(React.Profiler, { id: 'interface', onRender: this.#recordRoot }, element),
      ),
    );
  }

  #renders: Parameters<React.ProfilerOnRenderCallback>[] = [];
  #recordRender: React.ProfilerOnRenderCallback = (...sample) => {
    this.#reactMeasured = true;
    this.#renders.push(sample);
  };
  #recordRoot: React.ProfilerOnRenderCallback = (...sample) => {
    this.#reactMeasured = true;
    this.#reactMs += sample[2];
    this.#commits++;
    this.#renders.push(sample);
  };

  /** What React did since the last call, or nothing when it is not measured. */
  #takeReact(): { react?: ReactWork } {
    if (!this.#reactMeasured) return {};
    const react = { ms: this.#reactMs, commits: this.#commits, renders: this.#renders };
    this.#renders = [];
    this.#reactMs = 0;
    this.#commits = 0;
    return { react };
  }

  destroy() {
    this.#destroyed = true;
    this.frames.destroy();
    delete this.ctx.scrollPlaced;
    this.#observer = undefined;
    this.#readback.clear();
    this.#nodes = [];
    this.#scrollNodes = [];
    try {
      this.transitions?.clear();
      this.blends?.clear();
      this.input.destroy();
    } finally {
      try {
        this.#presentation?.destroy();
      } finally {
        try {
          this.#root.destroy();
        } finally {
          try {
            if (this.#values instanceof HostedValues) this.#values.clear();
          } finally {
            this.#layout.dispose();
          }
        }
      }
    }
  }

  setTextScale(scale: number) {
    if (this.ctx.textScale === scale) return;
    this.ctx.textScale = scale;
    this.ctx.epoch = (this.ctx.epoch ?? 0) + 1;
    this.ctx.invalidate('layout');
    // Every text leaf must re-measure.
    const walk = (n: HostNode) => {
      if (n.type === 'text') this.#layout.markDirty(n.yoga);
      for (const c of n.children) if (c instanceof HostNode) walk(c);
    };
    walk(this.#root.root);
  }

  #collect(root: HostNode) {
    // New arrays preserve the previous readback order until it has compared node identity.
    const nodes: HostNode[] = [],
      regions: HostNode[] = [];
    this.#windowDepth = 0;
    const visit = (node: HostNode, depth: number) => {
      nodes.push(node);
      if (node.props.role === 'listbox' && node.props.scrollHandle)
        this.#windowDepth = Math.max(this.#windowDepth, ++depth);
      if (node.props.style?.overflow === 'scroll') regions.push(node);
      for (const child of node.children) if (child instanceof HostNode && !child.exiting) visit(child, depth);
    };
    visit(root, 0);
    this.#nodes = nodes;
    this.#scrollNodes = regions;
    this.#treeDirty = false;
  }

  frame(
    batch: RenderContext,
    textures: ImageProvider,
    fonts: FontBook,
    size: { width: number; height: number; dpr: number; layoutScale?: number; cssWidth?: number; cssHeight?: number },
    now: number,
    dt: number,
    profile = false,
  ): FrameProfile | undefined {
    this.#painter.moving = false;
    const observer = this.#observer;
    const timed = profile || !!observer;
    const startedAt = timed ? this.#scheduler.now() : 0;
    const { width, height, dpr } = size;
    const hosted = this.#values instanceof HostedValues ? this.#values : undefined;
    if (this.#values.animating) this.#values.tick(now);
    if (hosted && this.reducedMotion) hosted.finishAnimations();
    const layoutScale = size.layoutScale ?? dpr;
    if (this.#scale !== layoutScale) {
      this.#layout.setPointScale(layoutScale);
      this.#scale = layoutScale;
      this.#layoutDirty = true;
    }
    const cssW = size.cssWidth ?? width / dpr;
    const cssH = size.cssHeight ?? height / dpr;
    if (this.#size[0] !== cssW || this.#size[1] !== cssH) {
      this.#size = [cssW, cssH];
      this.#layoutDirty = true;
    }
    const root = this.#root.root;
    const paintFrame: PaintFrame = {
      blends: this.blends,
      transitions: this.transitions,
      resized: this.#presentedSize[0] !== cssW || this.#presentedSize[1] !== cssH,
      batch,
      textures,
      fonts,
      dpr,
      pointer: this.input.pointerPosition,
      pixelSize: Math.max(1 / dpr, cssW / width, cssH / height),
      now,
      time: now / 1000,
      dt,
      ...this.theme,
      motion: this.motion,
      selectionColor: this.selectionColor,
      reducedMotion: this.reducedMotion,
    };
    const scrolls = HostedScrolls.plays(batch) ? this.ctx.hostedScrolls : undefined;
    let measured = false;
    const changed = new Set<HostNode>();
    let layoutMs = 0,
      readLayoutMs = 0,
      scrollCommitMs = 0,
      layoutPasses = 0;
    // A scroll-window commit changes the mounted tree. Settle it before painting,
    // including when the application calls frame() immediately after scrollTo().
    let settlementLimit = 3;
    let commandsOnly = false;
    for (let publications = 0; ; publications++) {
      this.ctx.timelines?.begin(now, dpr);
      // Even without cross-frame reuse, a command-only retry uses the boxes
      // calculated in this frame. A React commit restores the backend policy.
      if (this.#layoutDirty || (!commandsOnly && !this.#layout.canReuseLayout)) {
        if (layoutPasses === settlementLimit)
          throw new Error('Scroll subscriptions did not settle within the layout budget');
        layoutPasses++;
        const layoutAt = timed ? this.#scheduler.now() : 0;
        this.#layout.calculate(root.yoga, cssW, cssH);
        const readAt = timed ? this.#scheduler.now() : 0;
        if (this.#treeDirty) this.#collect(root);
        // Each nested virtual window mounts only after its parent publishes.
        // Keep the ordinary feedback budget and bound recursive list creation.
        settlementLimit = Math.max(settlementLimit, Math.min(16, this.#windowDepth + 2));
        // Measured windows can need several rounds to fill an overestimated viewport.
        if (this.#scrollNodes.some(hasMeasuredWindow)) settlementLimit = 16;
        this.#readback.update(this.#layout, this.#nodes, changed);
        this.#layoutVersion++;
        // A failed calculation or read must be retried even at the same viewport size.
        this.#layoutDirty = false;
        if (timed) {
          layoutMs += readAt - layoutAt;
          readLayoutMs += this.#scheduler.now() - readAt;
        }
      }
      // Scroll offsets and hit geometry change independently of relative layout boxes.
      const commitAt = timed ? this.#scheduler.now() : 0;
      const notifications: (() => void)[] = [];
      let followers: Map<AnimatedValue, HostNode> | undefined;
      for (const n of this.#scrollNodes) {
        prepareScroll(n, this.#layoutVersion);
        if (n.scrollSeek) {
          advanceSeek(n, now);
          // A host placement callback can synchronously dispose the root.
          if (this.#destroyed) return;
        }
        const value = n.props.scrollValue;
        if (value === undefined) continue;
        if (!(value instanceof AnimatedValue) || !value.belongsTo(this.#values))
          throw new Error('Expected a live animated value from this root for scrollValue');
        if (followers?.has(value)) throw new Error('A scrollValue can follow only one scroll region');
        (followers ??= new Map()).set(value, n);
      }
      this.ctx.touchGlide?.step(now);
      if (this.#destroyed) return;
      if (scrolls) for (const n of this.#scrollNodes) if (!n.overscrollY) scrolls.prepare(n, now);
      // Sample before measuring, not during traversal: an earlier sibling or
      // native tile may read a derived value from a later scroll region.
      if (followers) for (const [value, node] of followers) value.follow(node.scrollY, now);
      const presentation = this.#presentation;
      if (presentation) {
        const prepare = () =>
          presentation.prepare(
            root,
            this.#nodes,
            this.#painter,
            { ...paintFrame, dt: measured ? 0 : dt },
            size,
            this.ctx.epoch ?? 0,
          );
        measured = prepare() || measured;
        // A new native driver may round the requested position. Recheck tile
        // bounds once at the accepted offset, without advancing the animation clock.
        if (followers) {
          let moved = false;
          for (const [value, node] of followers)
            if (value.value !== node.scrollY) {
              value.follow(node.scrollY, now);
              moved = true;
            }
          if (moved) measured = prepare() || measured;
        }
      }
      // A final commit may only consume the last snapshot. Verify it without
      // publishing another round or losing an unreported change on failure.
      for (const n of this.#scrollNodes)
        updateScroll(n, notifications, publications === settlementLimit ? 'verify' : 'publish');
      const revision = this.#revision;
      if (notifications.length)
        this.#root.flushSync(() => {
          for (const notify of notifications) notify();
        });
      if (this.#destroyed) return;
      if (timed) scrollCommitMs += this.#scheduler.now() - commitAt;
      commandsOnly = revision === this.#revision;
      if (!commandsOnly) continue;
      if (!notifications.length) break;
      // A subscriber can issue a command or overwrite another region's
      // binding without committing. Resample before preparing tiles again,
      // even for a new animation starting at the current scroll offset.
      if (
        !this.#scrollNodes.some(
          ({ props: { scrollHandle, scrollValue }, scrollY }) =>
            (scrollHandle && hasPendingScroll(scrollHandle)) ||
            (scrollValue && (scrollValue.isRunning || scrollValue.value !== scrollY)),
        )
      )
        break;
    }
    if (changed.size) {
      this.#scheduler.microtask(() => {
        for (const n of changed)
          if (!n.destroyed && !n.retained) {
            try {
              n.props.onLayout?.({ x: n.box.x, y: n.box.y, width: n.box.w, height: n.box.h });
            } catch (error) {
              if (this.ctx.onError) this.ctx.onError(error);
              else console.error(error);
            }
          }
      });
    }

    const readAt = timed ? this.#scheduler.now() : 0;
    // Stretched canvas regions spring back (the rubber band, scroll.ts).
    for (const n of this.#scrollNodes) {
      if (paintFrame.reducedMotion) {
        // Drop the whole gesture, including any momentum left at rest. Do
        // not write to the logical scroll position or the native driver.
        n.elastic = undefined;
        n.overscrollY = 0;
      } else if (n.overscrollY !== 0) {
        stepOverscroll(n, now);
        scrolls?.prepare(n, now);
      }
    }
    this.#presentation?.capture(paintFrame, size);
    let paintEnd = 0;
    batch.begin(cssW * dpr, cssH * dpr, drawTime(paintFrame), width, height);
    this.blends?.begin();
    this.transitions?.begin({ ...paintFrame, nativeScrolling: this.#presentation?.active });
    scrolls?.begin(this.#scrollNodes);
    const paintStart = observer ? this.#scheduler.now() : 0;
    let accepted: (() => void) | undefined;
    try {
      try {
        if (hosted) {
          hosted.begin();
          for (const node of this.#scrollNodes) {
            const value = node.props.scrollValue;
            if (value) batch.bind?.({ scrollRegion: node.id, handle: value.handle, offset: node.scrollY });
          }
        }
        this.#painter.paint(
          root,
          {
            ...paintFrame,
            dt: measured ? 0 : dt,
            scrolls,
            nativeScrolling: this.#presentation?.covered ?? this.#presentation?.active,
          },
          true,
        );
        this.transitions?.submit(batch);
        scrolls?.submit(batch, now, this.#scheduler.now());
        accepted = this.ctx.timelines?.stage(batch, now);
      } finally {
        if (observer) paintEnd = this.#scheduler.now();
        batch.end();
      }
    } catch (error) {
      this.transitions?.rejected();
      this.blends?.finish(false);
      this.#painter.surface.finish(false);
      this.#painter.invalidateRecording();
      hosted?.finish(false);
      throw error;
    }
    this.#presentedSize = this.#size;
    this.#painter.surface.finish(true);
    this.transitions?.accepted();
    scrolls?.accepted();
    this.blends?.finish(true);
    hosted?.finish(true);
    accepted?.();
    // Input must release capture before even an instantaneous exit is freed.
    // Take a snapshot: input callbacks can start other exits during this pass.
    let completed: HostNode[] | undefined;
    if (this.ctx.exits) for (const node of this.ctx.exits) if (!node.inMotion) (completed ??= []).push(node);
    const paintedAt = timed ? this.#scheduler.now() : 0;
    // Focusing a control after paint can reveal it for the next frame.
    const regions = observer
      ? this.#scrollNodes.map(({ id, props, scrollY }) => ({
          id,
          handle: props.scrollHandle,
          label: props.label,
          offset: scrollY,
        }))
      : undefined;
    this.input.afterPaint();
    if (this.#destroyed) return;
    if (completed) for (const node of completed) node.parent?.remove(node, 'completed');
    this.#presentation?.afterPaint();
    const afterPaintMs = observer ? this.#scheduler.now() - paintedAt : 0;
    for (const node of this.#scrollNodes) finishScrollFrame(node);

    // Live region: the newest announced text.
    for (let i = this.input.announce ? this.#painter.visible.length - 1 : -1; i >= 0; i--) {
      const n = this.#painter.visible[i];
      if (
        n?.type === 'text' &&
        n.props.announce &&
        (!n.clip || (n.abs.y < n.clip.y + n.clip.h && n.abs.y + n.abs.h > n.clip.y))
      ) {
        this.input.announce?.(n.text.replace(/\*\*/g, ''));
        break;
      }
    }
    if (timed) {
      const endedAt = this.#scheduler.now();
      const measurements = {
        layoutMs,
        readLayoutMs,
        scrollCommitMs,
        paintMs: paintedAt - readAt,
        inputMs: endedAt - paintedAt,
        totalMs: endedAt - startedAt,
        mountedNodes: this.#nodes.length,
        layoutPasses,
        walkedNodes: this.#painter.walked,
        paintedNodes: this.#painter.visible.length,
        submittedQuads: batch.submittedQuads + (this.#presentation?.info.submittedQuads ?? 0),
      };
      if (this.#observer && regions) {
        try {
          this.#observer.frame({
            ...measurements,
            update: ++this.#updates,
            regions,
            painterMs: paintEnd - paintStart,
            batchEndMs: paintedAt - paintEnd,
            afterPaintMs,
            ...this.#takeReact(),
          });
        } catch (error) {
          if (this.ctx.onError) this.ctx.onError(error);
          else console.error(error);
        }
      }
      return profile ? measurements : undefined;
    }
  }
}
