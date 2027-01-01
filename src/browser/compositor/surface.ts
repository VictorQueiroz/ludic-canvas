import type { LiveImageSource, TextureUploader } from '../../gfx/textures.ts';
import type { DrawFrame } from '../../platform/commands.ts';
import type {
  LayerAnimationEvent,
  LayerProperties,
  RenderContext,
  Rgba,
  TextureResource,
} from '../../platform/contracts.ts';
import { LayerAnimations } from '../../platform/layer-animations.ts';
import { layerTransform, type LayerTransform, type PresentedTransforms } from '../../platform/layer-geometry.ts';
import { present } from '../../present.ts';
import type { HostNode } from '../../runtime/nodes.ts';
import { CompositorFields } from './fields.ts';
import { connectCompositor, type Link, type LinkOptions } from './link.ts';
import type { Result } from './messages.ts';
import { readLayers, type Layers } from './picture.ts';
import type { Unsupported } from './protocol.ts';
import { CompositorTiles, PictureRenderer } from './tiles.ts';

export interface SurfaceEvents {
  /** Everything uploaded is gone. */
  lost(): void;
  /** Uploads work again. The next renderer starts from nothing. */
  restored(): void;
  /** Where editors go has changed. */
  changed(): void;
  /** Nothing more will be drawn. */
  failed(error: Error, reason: Unsupported): void;
}
interface Picture extends Pick<DrawFrame, 'width' | 'height' | 'physicalWidth' | 'physicalHeight' | 'commands'> {
  images: readonly number[];
  layers: Layers;
}

const moved = [
  ...(['anchorX', 'anchorY', 'translateX', 'translateY'] as const),
  ...(['scaleX', 'scaleY', 'rotation'] as const),
];

const equal = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
/** The pixels as they are now, because the source can change before the worker reads them. */
function copyPixels(source: LiveImageSource) {
  const copy = new OffscreenCanvas(source.width, source.height);
  present(copy.getContext('2d'), '2D context').drawImage(source, 0, 0);
  return copy.transferToImageBitmap();
}

class LayerRenderer extends PictureRenderer {
  readonly #background: Rgba | undefined;
  readonly carriesEditors: (layer: number) => boolean;
  constructor(
    submit: (frame: DrawFrame) => void,
    background: Rgba | undefined,
    missing: (feature: string) => void,
    carriesEditors: (layer: number) => boolean,
  ) {
    super(submit, missing, { motion: 'layers' });
    this.#background = background;
    this.carriesEditors = carriesEditors;
  }
  override begin(...size: Parameters<PictureRenderer['begin']>) {
    super.begin(...size);
    if (this.#background) this.rect(0, 0, size[0], size[1], this.#background);
  }
}

/**
 * The page's side of a compositor in a worker. It sends pictures and images, and knows from the same
 * formulas where the worker shows each layer. The worker draws on a canvas of its own over `anchor`, which
 * keeps the input and the styles of the application and can still be drawn on if the worker fails.
 */
export class CompositorSurface {
  readonly uploader: TextureUploader;
  readonly fields: CompositorFields;
  /** What the browser scrolls itself. */
  readonly tiles: CompositorTiles;
  readonly #link: Link;
  readonly #canvas: HTMLCanvasElement;
  readonly #anchor: HTMLCanvasElement;
  readonly #events: SurfaceEvents;
  readonly #background: Rgba | undefined;
  readonly #motion = new LayerAnimations();
  readonly #missing = new Set<string>();
  #reports: LayerAnimationEvent[] = [];
  #shown: Picture | undefined;
  #sequence = 0;
  /** Pictures up to this one were built on something that is gone. */
  #renewed = 0;
  #images = 0;
  /** Images by their handle. One that belongs to another worker is unknown here, whatever its number. */
  readonly #ids = new WeakMap<object, number>();
  /** No longer wanted, but the next picture can still name them. */
  readonly #released = new Set<number>();

  static async open(
    anchor: HTMLCanvasElement,
    options: Omit<LinkOptions, 'presented'> & { background?: Rgba | undefined },
    events: SurfaceEvents,
  ): Promise<CompositorSurface> {
    const canvas = document.createElement('canvas');
    canvas.dataset.ludicCanvas = 'compositor';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText =
      'position:absolute;pointer-events:none;margin:0;padding:0;border:0;max-width:none;max-height:none';
    let surface: CompositorSurface | undefined;
    const link = await connectCompositor(() => canvas, options, {
      results: (results) => surface?.receive(results),
      lost: () => {
        surface?.reset();
        events.lost();
      },
      restored: events.restored,
      failed: events.failed,
      prepared: (id) => surface?.fields.prepared(id),
      dropped: (id) => {
        surface?.fields.dropped(id);
        events.changed();
      },
      tiled: ({ turn, tiles, refused }) => {
        // Those that were sent before a lost context name images that are gone.
        if (!surface || turn !== surface.tiles.generation) return;
        if (refused === undefined) surface.tiles.drawn(tiles);
        else events.failed(new Error(`The compositor refused a tile: reason ${refused}`), 'worker-failed');
      },
      tilesDropped: (token) => surface?.tiles.dropped(token),
    });
    surface = new CompositorSurface(link, canvas, anchor, options.background, events);
    return surface;
  }
  private constructor(
    link: Link,
    canvas: HTMLCanvasElement,
    anchor: HTMLCanvasElement,
    background: Rgba | undefined,
    events: SurfaceEvents,
  ) {
    this.#link = link;
    this.#canvas = canvas;
    this.#anchor = anchor;
    this.#background = background;
    this.#events = events;
    this.fields = new CompositorFields(this.#motion, link.send);
    this.tiles = new CompositorTiles({
      send: link.send,
      imageIds: (resources) => this.#imageIds(resources),
      missing: this.#warn,
      changed: events.changed,
    });
    anchor.after(canvas);
    document.addEventListener('visibilitychange', this.#visibility);
    this.#visibility();
    this.uploader = {
      maxSize: () => link.maxTextureSize,
      upload: (source, options) => this.#upload(source, options),
      release: (handle) => this.#release(handle),
    };
  }

  /** Starts over with a picture that depends on nothing sent before. Motion continues on the page. */
  reset() {
    this.#motion.clear();
    this.fields.reset();
    this.tiles.reset();
    this.#reports.push(...this.#motion.takeEvents());
    this.#shown = undefined;
    this.#renewed = this.#sequence;
  }
  createRenderer(): RenderContext {
    this.reset();
    return new LayerRenderer(
      (frame) => this.#submit(frame),
      this.#background,
      this.#warn,
      (layer) => this.fields.carries(layer),
    );
  }
  /** Keeps the canvas over the application's, whose content area it covers exactly. */
  place() {
    const anchor = this.#anchor;
    const shown = anchor.getBoundingClientRect();
    const { style } = this.#canvas;
    style.display = shown.width > 0 && shown.height > 0 ? 'block' : 'none';
    if (style.display === 'none') return;
    const css = getComputedStyle(anchor);
    const inset = (side: 'Left' | 'Right' | 'Top' | 'Bottom') =>
      parseFloat(css[`border${side}Width`]) + parseFloat(css[`padding${side}`]);
    const left = inset('Left');
    const top = inset('Top');
    const around = css.boxSizing === 'border-box';
    const width = parseFloat(css.width) - (around ? left + inset('Right') : 0);
    const height = parseFloat(css.height) - (around ? top + inset('Bottom') : 0);
    const [x = 0, y = 0] = css.transformOrigin.split(' ').map(parseFloat);
    const { zIndex, opacity, visibility, borderRadius, transform, translate, rotate, scale } = css;
    Object.assign(style, { zIndex, opacity, visibility, borderRadius, transform, translate, rotate, scale });
    Object.assign(style, {
      ...{ width: `${width}px`, height: `${height}px`, transformOrigin: `${x - left}px ${y - top}px` },
      ...{ left: `${anchor.offsetLeft + left}px`, top: `${anchor.offsetTop + top}px` },
    });
    if ([transform, translate, rotate, scale].some((value) => value && value !== 'none')) return;
    // An offset is a whole number, but the canvas may not be at one.
    const placed = this.#canvas.getBoundingClientRect();
    const zoom = placed.width / width || 1;
    style.left = `${anchor.offsetLeft + left + (shown.left - placed.left) / zoom + left}px`;
    style.top = `${anchor.offsetTop + top + (shown.top - placed.top) / zoom + top}px`;
  }
  /** Whether layers move, or came to rest and someone has yet to learn of it. */
  get moving() {
    return this.#motion.running() || this.#reports.length > 0 || this.fields.moving;
  }
  /** Hands over what has happened to the motion of layers. */
  settle(report: (event: LayerAnimationEvent) => void) {
    this.#sample();
    const reports = this.#reports;
    this.#reports = [];
    reports.forEach(report);
  }
  /** Where the worker shows the layers of these nodes now. Undefined if that is where they were painted. */
  presentedTransforms(nodes: readonly HostNode[]): PresentedTransforms | undefined {
    if (!this.#motion.size) return undefined;
    this.#sample();
    const transforms: Record<number, LayerTransform> = {};
    for (const { layerMatrix, paintedLayer, scrollLayer } of nodes)
      for (const layer of [layerMatrix && paintedLayer, scrollLayer]) {
        if (!layer) continue;
        const { id, props, dpr, parent } = layer;
        const shown = { ...this.#presented(id, props), ...(layer === scrollLayer && scrollLayer.held) };
        transforms[id] = layerTransform(shown, dpr, parent && transforms[parent.id]);
      }
    return transforms;
  }
  close() {
    this.fields.reset();
    this.tiles.reset();
    document.removeEventListener('visibilitychange', this.#visibility);
    this.#link.close();
    this.#canvas.remove();
  }

  readonly #warn = (feature: string) => {
    if (this.#missing.has(feature)) return;
    this.#missing.add(feature);
    console.warn(`[ludic-canvas] The compositor does not draw ${feature}`);
  };
  readonly #visibility = () => this.#link.send({ type: 'visible', visible: document.visibilityState === 'visible' });
  #sample() {
    this.#motion.sample(performance.now());
    this.#reports.push(...this.#motion.takeEvents());
  }
  #presented(id: number, props: LayerProperties): LayerProperties {
    const shown = { ...props };
    for (const property of moved) {
      const value = this.#motion.presented(id, property);
      if (typeof value === 'number') shown[property] = value;
    }
    return shown;
  }
  #upload(
    source: LiveImageSource | ImageBitmap,
    { premultiply, maxSize, into }: { premultiply: boolean; maxSize: number; into?: unknown },
  ) {
    const { width, height } = source;
    const limit = Math.min(maxSize, this.#link.maxTextureSize);
    if (width < 1 || height < 1 || width > limit || height > limit)
      throw new Error(`Texture dimensions ${width} x ${height} exceed the supported limit ${limit}`);
    const decoded = source instanceof ImageBitmap;
    const bitmap = decoded ? source : copyPixels(source);
    const id = ++this.#images;
    this.#link.send({ type: 'bitmap', id, bitmap, premultiply: premultiply && !decoded }, [bitmap]);
    // A picture on its way can still show the old pixels, so they are never overwritten.
    this.#release(into);
    const handle = {};
    this.#ids.set(handle, id);
    return { handle, width, height, bytes: width * height * 4 };
  }
  #imageId(handle: unknown) {
    return typeof handle === 'object' && handle ? this.#ids.get(handle) : undefined;
  }
  #imageIds(resources: readonly TextureResource[]) {
    return resources.map(({ handle }) => present(this.#imageId(handle), 'image of this renderer'));
  }
  #release(handle: unknown) {
    const id = this.#imageId(handle);
    if (id !== undefined) this.#released.add(id);
  }
  #submit({ width, height, physicalWidth, physicalHeight, commands, resources, animations = [] }: DrawFrame) {
    const images = this.#imageIds(resources);
    const before = this.#shown;
    const size = { width, height, physicalWidth, physicalHeight };
    const still =
      before &&
      !animations.length &&
      before.width === width &&
      before.height === height &&
      before.physicalWidth === physicalWidth &&
      before.physicalHeight === physicalHeight &&
      equal(before.images, images) &&
      equal(before.commands, commands);
    if (!still) {
      // The renderer writes the next picture over this one.
      const picture = { ...size, images, commands: commands.slice() };
      const layers = readLayers(picture.commands, before?.layers);
      const time = performance.now();
      this.#motion.submit(animations, new Set(layers.keys()), time);
      const base = before ? this.#sequence : 0;
      this.#link.send({ type: 'commit', sequence: ++this.#sequence, base, time, ...picture, animations, scrolls: [] });
      this.#shown = { ...picture, layers };
      this.fields.submitted(layers, images, animations.length > 0);
    }
    for (const id of this.#released)
      if (!images.includes(id)) {
        this.#released.delete(id);
        this.#link.send({ type: 'release', id });
      }
  }
  private receive(results: readonly Result[]) {
    for (const result of results) {
      // Those built on a refused picture are refused as well.
      if (result.type !== 'refused' || result.sequence <= this.#renewed) continue;
      const error = new Error(`The compositor refused a picture: reason ${result.reason}`);
      this.#events.failed(error, 'worker-failed');
      return;
    }
  }
}
