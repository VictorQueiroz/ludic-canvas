import { present } from '../present.ts';
import { BatchResources } from '../gfx/batch.ts';
import type { Font } from '../gfx/font.ts';
import { checkContext, fontSources, loadFonts, uploadFonts, type LoadedFont } from '../gfx/font-loading.ts';
import type { GL } from '../gfx/gl.ts';
import { webGLTextures } from '../gfx/textures.ts';
import { acquireWebGL, isWebGL2 } from '../gfx/webgl.ts';
import type { FontSource } from '../platform/root-types.ts';
import { positive, resourceLimits, throwIfAborted, type ResourceLimits } from '../resources.ts';
import type { FrameRequests } from '../runtime/frame-requests.ts';
import { defaultAssets } from '../defaults.ts';
import { compile } from '../wasm/host.ts';

/** A frame that took longer than `slowFrameMs`. The other roots of the host waited for it. */
export interface SlowFrame {
  /** The root's `name`. */
  root: string;
  /** Layout, text, painting and the copy to its canvas. React renders components between frames, so not those. */
  ms: number;
}

/** What the roots of one host share. */
export interface UIHostOptions {
  /** WebGL 1 by default. 'auto' tries WebGL 2 first. */
  renderer?: 'auto' | 'webgl1' | 'webgl2';
  /** First face is the default. Omit to use bundled Barlow Condensed. */
  fonts?: readonly FontSource[];
  /** WebAssembly URL or bytes. Defaults to the bundled Yoga reactor. */
  layout?: string | ArrayBuffer | Uint8Array;
  /** Limits for the fonts and the layout module. Each root has its own for images. */
  resourceLimits?: Partial<ResourceLimits>;
  /** Report frames that take longer than this. Default: 16. */
  slowFrameMs?: number;
  onSlowFrame?: (frame: SlowFrame) => void;
  /** Abort creation; after creation, abort destroys the host and its roots. */
  signal?: AbortSignal;
  onContextLost?: () => void;
  onContextRestored?: () => void;
  /** Failures of what is shared. A root reports its own to its own onError. */
  onError?: (error: unknown) => void;
}

/** Created by `createUIHost`, and passed to each root as `createUI({ host })`. */
export interface UIHost {
  /** Destroy every root of this host, then free what they shared. Idempotent. */
  destroy(): void;
}

/** What a host needs to know of a root. */
export interface HostMember {
  readonly name: string;
  lost(): void;
  restored(): void;
  failed(error: unknown): void;
  destroy(): void;
}
interface Loop {
  frames: FrameRequests;
  tick: (now: number) => void;
}

export class SharedHost implements UIHost {
  readonly gl: GL;
  readonly layout: WebAssembly.Module;
  readonly skipped: readonly string[];
  fonts: Font[] = [];
  lost = false;
  #drawing: BatchResources | undefined;
  /** The root whose frame is being drawn. */
  #current: HostMember | undefined;
  #started = 0;
  /** In the order they were created, with the device pixels each one needs. */
  readonly #members = new Map<HostMember, { width: number; height: number }>();
  readonly #loops = new Set<Loop>();
  readonly #loaded: readonly LoadedFont[];
  readonly #options: UIHostOptions;
  readonly #limits: Readonly<ResourceLimits>;
  readonly #lifetime = new AbortController();
  #generation = 0;
  #names = 0;
  #raf = 0;

  private constructor(
    gl: GL,
    layout: WebAssembly.Module,
    loaded: readonly LoadedFont[],
    options: UIHostOptions,
    limits: Readonly<ResourceLimits>,
  ) {
    this.gl = gl;
    this.layout = layout;
    this.#loaded = loaded;
    this.#options = options;
    this.#limits = limits;
    this.skipped = options.renderer === 'auto' && !isWebGL2(gl) ? ['webgl2:no-context'] : [];
    const { signal } = this.#lifetime;
    gl.canvas.addEventListener(
      'webglcontextlost',
      (event) => {
        event.preventDefault();
        this.#lose();
      },
      { signal },
    );
    gl.canvas.addEventListener(
      'webglcontextrestored',
      () => {
        this.#restore().catch((error: unknown) => {
          if (!this.destroyed) this.#report(error);
        });
      },
      { signal },
    );
    options.signal?.addEventListener('abort', this.destroy, { once: true, signal });
  }

  static async create(options: UIHostOptions): Promise<SharedHost> {
    const limits = resourceLimits(options.resourceLimits);
    positive(options.slowFrameMs ?? 16, 'slowFrameMs');
    const sources = fontSources(options.fonts);
    throwIfAborted(options.signal);
    // The context comes first, so that an unsupported renderer fails before any download.
    const gl = acquireWebGL(document.createElement('canvas'), options.renderer);
    const pending = new AbortController();
    const { signal } = pending;
    const abort = () => pending.abort(options.signal?.reason);
    options.signal?.addEventListener('abort', abort, { once: true });
    try {
      const [layout, loaded] = await Promise.all([
        compile(options.layout ?? defaultAssets.layout, { signal, maxBytes: limits.maxBytes }),
        loadFonts(sources, signal, limits),
      ]);
      throwIfAborted(signal);
      const host = new SharedHost(gl, layout, loaded, options, limits);
      try {
        await host.#prepare();
        return host;
      } catch (error) {
        host.destroy();
        throw error;
      }
    } catch (error) {
      pending.abort();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      throw error;
    } finally {
      options.signal?.removeEventListener('abort', abort);
    }
  }

  get destroyed() {
    return this.#lifetime.signal.aborted;
  }
  get drawing() {
    return present(this.#drawing, 'shared drawing resources');
  }
  nextName() {
    return `root ${++this.#names}`;
  }
  add(member: HostMember) {
    this.#members.set(member, { width: 1, height: 1 });
  }
  remove(member: HostMember) {
    this.#members.delete(member);
  }

  /** Calls `tick` in the host's own animation frame whenever `frames` needs one. Returns how to leave. */
  run(frames: FrameRequests, tick: (now: number) => void) {
    const loop = { frames, tick };
    this.#loops.add(loop);
    const unsubscribe = frames.subscribe(this.#wake);
    return () => {
      unsubscribe();
      this.#loops.delete(loop);
      if (!this.#loops.size) {
        cancelAnimationFrame(this.#raf);
        this.#raf = 0;
      }
    };
  }
  readonly #wake = () => {
    if (!this.#raf && !this.destroyed) this.#raf = requestAnimationFrame(this.#tick);
  };
  readonly #tick = (now: number) => {
    this.#raf = 0;
    // A root can stop or destroy another one while it draws.
    for (const loop of [...this.#loops]) if (this.#loops.has(loop) && loop.frames.needed()) loop.tick(now);
  };

  /** Makes the surface large enough for every root. Each one draws in its lower left corner. */
  resize(member: HostMember, width: number, height: number) {
    if (this.#current)
      throw new Error(`"${member.name}" cannot draw while "${this.#current.name}" of the same host is drawing`);
    const size = this.#members.get(member);
    if (!size) return;
    size.width = width;
    size.height = height;
    let w = 1,
      h = 1;
    for (const other of this.#members.values()) {
      w = Math.max(w, other.width);
      h = Math.max(h, other.height);
    }
    const { canvas } = this.gl;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    if (this.gl.drawingBufferWidth < width || this.gl.drawingBufferHeight < height)
      throw new Error(`The browser cannot give this host a surface of ${w} x ${h} pixels`);
  }
  begin(member: HostMember) {
    this.#current = member;
    this.#started = performance.now();
  }
  /** Copies the finished picture. Without one, the canvas keeps the last. */
  present(target: CanvasRenderingContext2D, width: number, height: number) {
    if (this.destroyed || this.gl.isContextLost()) return;
    const { canvas } = this.gl;
    target.globalCompositeOperation = 'copy';
    target.drawImage(canvas, 0, canvas.height - height, width, height, 0, 0, width, height);
  }
  end() {
    const member = this.#current;
    this.#current = undefined;
    const ms = performance.now() - this.#started;
    if (member && ms > (this.#options.slowFrameMs ?? 16))
      this.#notify(() => this.#options.onSlowFrame?.({ root: member.name, ms }));
  }

  async #prepare() {
    const { gl } = this;
    const attempt = ++this.#generation;
    const uploader = webGLTextures(gl);
    const fonts = await uploadFonts(this.#loaded, uploader, this.#limits.maxTextureSize, () =>
      checkContext(gl, this.#lifetime.signal),
    );
    try {
      checkContext(gl, this.#lifetime.signal);
      if (attempt !== this.#generation) throw new Error('WebGL context lost while loading fonts');
      this.#drawing = new BatchResources(gl);
      this.fonts = fonts;
    } catch (error) {
      for (const font of fonts) uploader.release(font.texture.handle);
      throw error;
    }
  }
  #lose() {
    this.lost = true;
    this.#generation++;
    for (const member of [...this.#members.keys()]) member.lost();
    this.#notify(this.#options.onContextLost);
  }
  async #restore() {
    const attempt = this.#generation + 1;
    try {
      await this.#prepare();
    } catch (error) {
      // Lost again meanwhile: the next restoration takes over.
      if (attempt !== this.#generation) return;
      throw error;
    }
    this.lost = false;
    for (const member of [...this.#members.keys()])
      try {
        member.restored();
      } catch (error) {
        member.failed(error);
      }
    this.#notify(this.#options.onContextRestored);
  }

  readonly destroy = () => {
    if (this.destroyed) return;
    this.#lifetime.abort();
    cancelAnimationFrame(this.#raf);
    for (const member of [...this.#members.keys()])
      try {
        member.destroy();
      } catch (error) {
        member.failed(error);
      }
    this.#members.clear();
    this.#loops.clear();
    for (const font of this.fonts) webGLTextures(this.gl).release(font.texture.handle);
    this.#drawing?.dispose();
    // Nothing else can use this context. Browsers allow few, and collect them late.
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl.canvas.width = this.gl.canvas.height = 1;
  };

  #report(error: unknown) {
    try {
      (this.#options.onError ?? ((error: unknown) => console.error('[ludic-canvas]', error)))(error);
    } catch (callbackError) {
      console.error('[ludic-canvas] onError failed', callbackError);
    }
  }
  #notify(callback: (() => void) | undefined) {
    try {
      callback?.();
    } catch (error) {
      this.#report(error);
    }
  }
}

/**
 * Create what several roots on a page can share: one WebGL context with its shaders, the font textures, the
 * compiled layout module and the frame loop. Pass it to each root as `createUI({ host, name })`.
 */
export async function createUIHost(options: UIHostOptions = {}): Promise<UIHost> {
  return SharedHost.create(options);
}
