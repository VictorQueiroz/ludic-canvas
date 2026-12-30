// UiRuntime: per-frame glue between React's host tree, Yoga and the painter.

import type { FrameObserver, ReactWork } from './observer.ts';
import { ReactTrace } from './react-profile.ts';
import { createElement, Profiler, type ProfilerOnRenderCallback, type ReactNode } from 'react';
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
import { updateScroll, prepareScroll, finishScrollFrame, stepOverscroll } from '../scroll.ts';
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
  #scale = 0;
  #revision = 0;
  theme = { focusRing: '#90b4ff', textColor: '#edf2ff', emphasisColor: '#90b4ff' };
  reducedMotion = false;

  #observer: FrameObserver | undefined;
  constructor(options: RuntimeDependencies) {
    this.#observer = options.observer;
    this.#profilesReact = options.observer?.react ?? false;
    this.#layout = options.layout;
    this.#presentation = options.presentation;
    this.ctx = {
      layout: options.layout,
      fonts: options.fonts,
      textScale: 1,
      scheduler: options.scheduler,
      invalidate: () => {
        this.#revision++;
      },
      onError: options.onError,
      nativeScrollSupported: Boolean(options.presentation),
    };
    this.#root = createUiRoot(this.ctx);
    try {
      this.input = options.input(this.#painter, (callback) => this.#root.flushSync(callback));
    } catch (error) {
      this.#root.destroy();
      throw error;
    }
  }

  /** Development aid: the host tree with computed boxes. */
  inspectReactCaches() {
    return this.#root.inspectReactCaches();
  }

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
  render(element: ReactNode) {
    if (!this.#profilesReact) return this.#root.render(element);
    this.#root.render(
      createElement(
        ReactTrace.Provider,
        { value: this.#recordRender },
        createElement(Profiler, { id: 'interface', onRender: this.#recordRoot }, element),
      ),
    );
  }

  #renders: Parameters<ProfilerOnRenderCallback>[] = [];
  #recordRender: ProfilerOnRenderCallback = (...sample) => {
    this.#reactMeasured = true;
    this.#renders.push(sample);
  };
  #recordRoot: ProfilerOnRenderCallback = (...sample) => {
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
    this.#observer = undefined;
    this.#readback.clear();
    try {
      this.input.destroy();
    } finally {
      try {
        this.#presentation?.destroy();
      } finally {
        try {
          this.#root.destroy();
        } finally {
          this.#layout.dispose();
        }
      }
    }
  }

  setTextScale(scale: number) {
    if (this.ctx.textScale === scale) return;
    this.ctx.textScale = scale;
    this.ctx.invalidate();
    // Every text leaf must re-measure.
    const walk = (n: HostNode) => {
      if (n.type === 'text') this.#layout.markDirty(n.yoga);
      for (const c of n.children) if (c instanceof HostNode) walk(c);
    };
    walk(this.#root.root);
  }

  frame(
    batch: RenderContext,
    textures: ImageProvider,
    fonts: FontBook,
    size: { width: number; height: number; dpr: number; cssWidth?: number; cssHeight?: number },
    now: number,
    dt: number,
    profile = false,
  ): FrameProfile | undefined {
    const observer = this.#observer;
    const timed = profile || !!observer;
    const startedAt = timed ? this.ctx.scheduler!.now() : 0;
    const { width, height, dpr } = size;
    if (this.#scale !== dpr) {
      this.#scale = dpr;
      this.#layout.setPointScale(dpr);
    }
    const cssW = size.cssWidth ?? width / dpr;
    const cssH = size.cssHeight ?? height / dpr;
    if (this.#size[0] !== cssW || this.#size[1] !== cssH) this.#size = [cssW, cssH];
    const root = this.#root.root;
    const paintFrame: PaintFrame = {
      batch,
      textures,
      fonts,
      dpr,
      now,
      time: now / 1000,
      dt,
      ...this.theme,
      reducedMotion: this.reducedMotion,
    };
    let measured = false;
    let nodes: HostNode[] = [];
    const changed = new Set<HostNode>();
    let layoutMs = 0,
      readLayoutMs = 0,
      scrollCommitMs = 0,
      layoutPasses = 0;
    // A scroll-window commit changes the mounted tree. Settle it before painting,
    // including when the application calls frame() immediately after scrollTo().
    for (let pass = 0; pass < 3; pass++) {
      layoutPasses++;
      const layoutAt = timed ? this.ctx.scheduler!.now() : 0;
      this.#layout.calculate(root.yoga, cssW, cssH);
      const readAt = timed ? this.ctx.scheduler!.now() : 0;
      nodes = [];
      const collect = (n: HostNode) => {
        nodes.push(n);
        for (const c of n.children) if (c instanceof HostNode) collect(c);
      };
      collect(root);
      this.#readback.update(this.#layout, nodes, changed);
      const commitAt = timed ? this.ctx.scheduler!.now() : 0;
      const notifications: (() => void)[] = [];
      for (const n of nodes) prepareScroll(n);
      if (this.#presentation)
        measured =
          this.#presentation.prepare(
            root,
            nodes,
            this.#painter,
            { ...paintFrame, dt: measured ? 0 : dt },
            size,
            this.#revision,
          ) || measured;
      for (const n of nodes) updateScroll(n, notifications, true);
      const revision = this.#revision;
      if (notifications.length)
        this.#root.flushSync(() => {
          for (const notify of notifications) notify();
        });
      if (timed) {
        layoutMs += readAt - layoutAt;
        readLayoutMs += commitAt - readAt;
        scrollCommitMs += this.ctx.scheduler!.now() - commitAt;
      }
      if (revision === this.#revision) break;
      if (pass === 2) throw new Error('Scroll subscriptions did not settle within three layout passes');
    }
    if (changed.size) {
      this.ctx.scheduler!.microtask(() => {
        for (const n of changed)
          if (!n.destroyed) {
            try {
              n.props.onLayout?.({ x: n.box.x, y: n.box.y, width: n.box.w, height: n.box.h });
            } catch (error) {
              if (this.ctx.onError) this.ctx.onError(error);
              else console.error(error);
            }
          }
      });
    }

    const readAt = timed ? this.ctx.scheduler!.now() : 0;
    // Stretched canvas regions spring back (the rubber band, scroll.ts).
    for (const n of nodes) if (n.overscrollY !== 0) stepOverscroll(n, now);
    this.#presentation?.capture(paintFrame, size);
    let paintEnd = 0;
    batch.begin(cssW * dpr, cssH * dpr, now / 1000, width, height);
    const paintStart = observer ? this.ctx.scheduler!.now() : 0;
    try {
      this.#painter.paint(root, { ...paintFrame, dt: measured ? 0 : dt, nativeScrolling: this.#presentation?.active });
    } finally {
      if (observer) paintEnd = this.ctx.scheduler!.now();
      batch.end();
    }
    const paintedAt = timed ? this.ctx.scheduler!.now() : 0;
    // Focusing a control after paint can reveal it for the next frame.
    const regions = observer
      ? nodes
          .filter((n) => n.props.style?.overflow === 'scroll')
          .map(({ id, props, scrollY }) => ({
            id,
            handle: props.scrollHandle,
            label: props.label,
            offset: scrollY,
          }))
      : undefined;
    this.input.afterPaint();
    this.#presentation?.afterPaint();
    const afterPaintMs = observer ? this.ctx.scheduler!.now() - paintedAt : 0;
    for (const node of nodes) finishScrollFrame(node);

    // Live region: the newest announced text.
    for (let i = this.#painter.visible.length - 1; i >= 0; i--) {
      const n = this.#painter.visible[i]!;
      if (
        n.type === 'text' &&
        n.props.announce &&
        (!n.clip || (n.abs.y < n.clip.y + n.clip.h && n.abs.y + n.abs.h > n.clip.y))
      ) {
        this.input.announce(n.text.replace(/\*\*/g, ''));
        break;
      }
    }
    if (timed) {
      const endedAt = this.ctx.scheduler!.now();
      const measurements = {
        layoutMs,
        readLayoutMs,
        scrollCommitMs,
        paintMs: paintedAt - readAt,
        inputMs: endedAt - paintedAt,
        totalMs: endedAt - startedAt,
        mountedNodes: nodes.length,
        layoutPasses,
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
