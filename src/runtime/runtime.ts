// UiRuntime: per-frame glue between React's host tree, Yoga and the painter.

import { createElement, type ReactNode } from 'react';
import { AnimatedContext } from '../context.ts';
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
  readonly #values: AnimatedValueSystem;
  theme = { focusRing: '#90b4ff', textColor: '#edf2ff', emphasisColor: '#90b4ff' };
  reducedMotion = false;

  constructor(options: RuntimeDependencies) {
    this.#layout = options.layout;
    this.#presentation = options.presentation;
    this.#values = new AnimatedValueSystem(() => options.scheduler.now());
    this.#values.reducedMotion = () => this.reducedMotion;
    this.ctx = {
      animatedValues: this.#values,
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
  dump(): unknown {
    const walk = (n: HostNode): unknown => ({
      t: n.type,
      text: n.type === 'text' ? n.text.slice(0, 24) : undefined,
      box: [n.box.x, n.box.y, n.box.w, n.box.h].map((v) => Math.round(v * 10) / 10),
      c: n.children.filter((c): c is HostNode => c instanceof HostNode).map(walk),
    });
    return walk(this.#root.root);
  }

  render(element: ReactNode) {
    this.#root.render(createElement(AnimatedContext.Provider, { value: this.#values }, element));
  }

  destroy() {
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
    const startedAt = profile ? this.ctx.scheduler!.now() : 0;
    if (this.#values.animating) {
      this.#values.tick(now);
      this.#revision++;
    }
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
      const layoutAt = profile ? this.ctx.scheduler!.now() : 0;
      this.#layout.calculate(root.yoga, cssW, cssH);
      const readAt = profile ? this.ctx.scheduler!.now() : 0;
      nodes = [];
      const collect = (n: HostNode) => {
        nodes.push(n);
        for (const c of n.children) if (c instanceof HostNode) collect(c);
      };
      collect(root);
      this.#readback.update(this.#layout, nodes, changed);
      const commitAt = profile ? this.ctx.scheduler!.now() : 0;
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
      if (profile) {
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

    const readAt = profile ? this.ctx.scheduler!.now() : 0;
    // Stretched canvas regions spring back (the rubber band, scroll.ts).
    for (const n of nodes) if (n.overscrollY !== 0) stepOverscroll(n, now);
    this.#presentation?.capture(paintFrame, size);
    batch.begin(cssW * dpr, cssH * dpr, now / 1000, width, height);
    try {
      this.#painter.paint(root, { ...paintFrame, dt: measured ? 0 : dt, nativeScrolling: this.#presentation?.active });
    } finally {
      batch.end();
    }
    const paintedAt = profile ? this.ctx.scheduler!.now() : 0;
    this.input.afterPaint();
    this.#presentation?.afterPaint();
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
    if (profile) {
      const endedAt = this.ctx.scheduler!.now();
      return {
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
    }
  }
}
