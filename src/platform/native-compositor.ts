import type { LayerAnimationEvent, LayerProperties, RenderContext, Rgba } from './contracts.ts';
import type { Message } from '../browser/compositor/messages.ts';
import { decode, encode } from '../browser/compositor/wire.ts';
import type { HostNode } from '../runtime/nodes.ts';
import type { Painter } from '../runtime/paint.ts';
import { present } from '../present.ts';
import { CommandRenderer, type DrawFrame } from './commands.ts';
import { DrivenScrolls } from './driven-scrolls.ts';
import type { SemanticNode } from './host.ts';
import { LayerAnimations } from './layer-animations.ts';
import { layerTransform, type LayerTransform, type PresentedTransforms } from './layer-geometry.ts';
import { DRAW_COMMAND_STRIDE, DrawOp, layerFields } from './draw-ops.ts';
import { layersIn, sameNumbers } from './layers-in.ts';
import { NativeScrollPresentation } from './native-scroll.ts';

/** A host that draws with the C++ compositor on a thread of its own. Everything crosses as numbers. */
export interface CompositorBridge {
  compositorVersion?: number;
  /** One message, as src/browser/compositor/wire.ts writes it, and what travels beside its fields. */
  compositorSend?(surface: number, fields: Float64Array, bulk?: Float32Array | Uint8Array): void;
  /** What has happened since the last call, or nothing. */
  compositorResults?(surface: number): Float64Array | undefined;
  /** The regions that the window scrolls by itself: layer, x, y, width, height, content and sideways of each. */
  compositorRegions?(surface: number, rows: Float64Array): void;
  /** Where the text fields belong in a commit and in those after it: key, layer, x and y of each, with that
   * layer not scrolled. */
  compositorFields?(surface: number, sequence: number, rows: Float64Array): void;
}

const background: Rgba = [16 / 255, 22 / 255, 32 / 255, 1];
const moved = ['anchorX', 'anchorY', 'translateX', 'translateY', 'scaleX', 'scaleY', 'rotation'] as const;

class LayerRenderer extends CommandRenderer {
  readonly #missing = new Set<string>();
  constructor(submit: (frame: DrawFrame) => void) {
    super(submit, { version: 2, motion: 'layers', surfaceTreatments: true, arcs: true });
  }
  override begin(...size: Parameters<CommandRenderer['begin']>) {
    super.begin(...size);
    this.rect(0, 0, size[0], size[1], background);
  }
  innerGlow() {
    this.#miss('innerGlow');
  }
  backdrop() {
    this.#miss('backdropBlur');
  }
  #miss(feature: string) {
    if (this.#missing.has(feature)) return;
    this.#missing.add(feature);
    console.warn(`[ludic-canvas] The compositor does not draw ${feature}`);
  }
}

interface Picture extends Pick<DrawFrame, 'width' | 'height' | 'physicalWidth' | 'physicalHeight' | 'commands'> {
  images: readonly number[];
  scrolls: readonly number[];
  inside: ReadonlyMap<number, readonly number[]>;
}
interface Offset {
  /** In pixels of the layer. */
  value: number;
  /** Pixels for each point of the region. Another display can change it. */
  scale: number;
  /** When it was last set from here. What the compositor reports from before then is out of date. */
  time: number;
  waiting?: boolean;
}

/**
 * One root's side of a compositor on another thread. It sends pictures, knows from the same formulas where
 * they show each layer, and hears how far the window has scrolled by itself.
 */
export class NativeCompositor {
  readonly renderer: RenderContext;
  readonly scrolls = new DrivenScrolls();
  readonly presentation: NativeScrollPresentation;
  readonly #bridge: Required<CompositorBridge>;
  readonly #surface: number;
  readonly #now: () => number;
  readonly #motion = new LayerAnimations();
  #reports: LayerAnimationEvent[] = [];
  readonly #offsets = new Map<number, Offset>();
  readonly #released = new Set<number>();
  #shown: Picture | undefined;
  #sequence = 0;
  #regions: readonly number[] = [];
  #fields: readonly number[] = [];
  #geometry: readonly number[] = [];
  /** How far each layer was scrolled when the last transforms were read. */
  #read = new Map<number, number>();
  #painter: Painter | undefined;

  constructor(bridge: Required<CompositorBridge>, surface: number, now: () => number) {
    this.#bridge = bridge;
    this.#surface = surface;
    this.#now = now;
    this.renderer = new LayerRenderer((frame) => this.#submit(frame));
    this.presentation = new DrivenPresentation(
      (geometry) => {
        this.#geometry = geometry;
      },
      (id) => this.#offset(id),
      (id, offset) => this.#scrollTo(id, offset),
      {
        prepare: (painter) => {
          this.#painter = painter;
        },
        painted: () => this.#publish(),
      },
    );
  }

  /** Hands over what has happened, before each frame and each input. */
  settle(report: (event: LayerAnimationEvent) => void) {
    const fields = this.#bridge.compositorResults(this.#surface);
    for (const result of fields ? decode(fields) : []) {
      if (result.type === 'refused') throw new Error(`The compositor refused a picture: reason ${result.reason}`);
      if (result.type === 'failed') throw new Error('The compositor cannot draw');
      if (result.type !== 'scrolled') continue;
      const offset = this.#offsets.get(result.layer);
      if (!offset || result.time < offset.time) continue;
      offset.value = result.offset;
    }
    this.#sample();
    const reports = this.#reports;
    this.#reports = [];
    reports.forEach(report);
  }
  /** Where the compositor shows each layer now. */
  presentedTransforms(): PresentedTransforms | undefined {
    const nodes = this.#painter?.visible ?? [];
    const driven = new Map([...this.scrolls.painted()].map((region) => [region.layer, region]));
    this.#read.clear();
    if (!this.#motion.size && !driven.size) return undefined;
    this.#sample();
    const transforms: Record<number, LayerTransform> = {};
    for (const { layerMatrix, paintedLayer, scrollLayer } of nodes)
      for (const layer of [layerMatrix && paintedLayer, scrollLayer]) {
        if (!layer) continue;
        const { id, props, dpr, parent } = layer;
        const shown = { ...this.#presented(id, props), ...(layer === scrollLayer && scrollLayer.held) };
        const offset = driven.has(id) ? this.#offsets.get(id)?.value : undefined;
        if (offset !== undefined) shown.translateY = -offset;
        this.#read.set(id, -shown.translateY);
        transforms[id] = layerTransform(shown, dpr, parent && transforms[parent.id]);
      }
    return transforms;
  }
  /** Tells the window where its text fields belong. Call it before the fields themselves are given. */
  placeFields(nodes: readonly SemanticNode[]) {
    const editors = nodes.filter(({ editor }) => editor);
    if (!editors.length && !this.#fields.length) return;
    const layers = new Map<number, { layer: number; scale: number }>();
    const driven = new Map([...this.scrolls.painted()].map((region) => [region.node, region]));
    for (const node of this.#painter?.visible ?? []) {
      if (!node.props.editor) continue;
      for (let parent = node.parent; parent; parent = parent.parent) {
        const region = driven.get(parent);
        if (!region) continue;
        layers.set(node.semanticKey, region);
        break;
      }
    }
    const rows = editors.flatMap(({ key, x, y }) => {
      const region = layers.get(key);
      const offset = region ? (this.#read.get(region.layer) ?? 0) / region.scale : 0;
      // Without the last bits of the sum, which would differ after every scroll.
      return [key, region?.layer ?? 0, x, Math.round((y + offset) * 1024) / 1024];
    });
    if (sameNumbers(rows, this.#fields)) return;
    this.#fields = rows;
    this.#bridge.compositorFields(this.#surface, this.#sequence, Float64Array.from(rows));
  }
  release(image: number) {
    this.#released.add(image);
  }

  #send(message: Message) {
    const { fields, commands, pixels } = encode(message);
    this.#bridge.compositorSend(this.#surface, Float64Array.from(fields), commands ?? pixels);
  }
  #sample() {
    this.#motion.sample(this.#now());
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
  #region(key: number) {
    for (const region of this.scrolls.painted()) if (region.node.semanticKey === key) return region;
    return undefined;
  }
  #offset(key: number) {
    const region = this.#region(key);
    const offset = region && this.#offsets.get(region.layer);
    return offset && offset.value / offset.scale;
  }
  /** It follows the next picture, whose content it may need. */
  #scrollTo(key: number, offset: number) {
    const region = this.#region(key);
    // A region without a picture starts where its first one puts it.
    if (!region) return;
    const { layer, scale } = region;
    this.#offsets.set(layer, { value: offset * scale, scale, time: this.#now(), waiting: true });
  }
  /** The compositor knows how far it has scrolled a region, so that alone makes no other picture. */
  #settled(painted: Float32Array) {
    // The renderer writes the next picture over this one.
    const commands = painted.slice();
    for (let at = 0; at < commands.length; at += DRAW_COMMAND_STRIDE) {
      const op = commands[at];
      if ((op === DrawOp.LayerOpen || op === DrawOp.LayerReuse) && this.#offsets.has(commands[at + 1] ?? 0))
        commands[at + layerFields.translateY] = 0;
    }
    return commands;
  }
  #submit(frame: DrawFrame) {
    const { width, height, physicalWidth, physicalHeight, resources, animations = [] } = frame;
    const commands = this.#settled(frame.commands);
    const images = resources.map(({ handle }) => {
      if (typeof handle !== 'number') throw new Error('Expected an image of this root');
      return handle;
    });
    const before = this.#shown;
    const inside = layersIn(commands, before?.inside);
    const regions = [...this.scrolls.painted()].filter(({ layer }) => inside.has(layer));
    const scrolls = regions.map(({ layer, limit, scale }) => ({ layer, axis: 'y' as const, limit: limit * scale }));
    const numbers = scrolls.flatMap(({ layer, limit }) => [layer, limit]);
    const size = { width, height, physicalWidth, physicalHeight };
    const still =
      before &&
      !animations.length &&
      before.width === width &&
      before.height === height &&
      before.physicalWidth === physicalWidth &&
      before.physicalHeight === physicalHeight &&
      sameNumbers(before.scrolls, numbers) &&
      sameNumbers(before.images, images) &&
      sameNumbers(before.commands, commands);
    if (!still) {
      const time = this.#now();
      this.#motion.submit(animations, new Set(inside.keys()), time);
      const picture = { ...size, images, commands };
      const base = before ? this.#sequence : 0;
      this.#send({ type: 'commit', sequence: ++this.#sequence, base, time, ...picture, animations, scrolls });
      this.#shown = { ...picture, inside, scrolls: numbers };
    }
    const live = new Set(regions.map(({ layer }) => layer));
    for (const layer of this.#offsets.keys()) if (!live.has(layer)) this.#offsets.delete(layer);
    for (const { node, layer, scale } of regions) {
      const offset = this.#offsets.get(layer);
      if (!offset) {
        this.#offsets.set(layer, { value: node.paintedScrollY * scale, scale, time: 0 });
        continue;
      }
      if (offset.scale !== scale) {
        // The compositor counts in pixels and keeps its number. Whole ones, or text would lie between two rows.
        offset.value = Math.round((offset.value / offset.scale) * scale);
        offset.scale = scale;
        offset.waiting = true;
      }
      if (offset.waiting) {
        offset.waiting = false;
        offset.time = this.#now();
        this.#send({ type: 'scroll-to', layer, axis: 'y', offset: offset.value, time: offset.time });
      }
    }
    for (const id of this.#released)
      if (!images.includes(id)) {
        this.#released.delete(id);
        this.#send({ type: 'release', id });
      }
  }
  /** After each paint: which wheel belongs to which layer. */
  #publish() {
    const layers = new Map([...this.scrolls.painted()].map(({ node, layer }) => [node.semanticKey, layer]));
    const rows: number[] = [];
    for (let at = 0; at < this.#geometry.length; at += 8) {
      const [key = 0, x = 0, y = 0, w = 0, h = 0, content = 0, , sideways = 0] = this.#geometry.slice(at, at + 8);
      const layer = layers.get(key);
      if (layer !== undefined && this.#offsets.has(layer)) rows.push(layer, x, y, w, h, content, sideways);
    }
    if (sameNumbers(rows, this.#regions)) return;
    this.#regions = rows;
    this.#bridge.compositorRegions(this.#surface, Float64Array.from(rows));
  }
}

/** The regions that the other native host gives to AppKit. Here the compositor scrolls them. */
class DrivenPresentation extends NativeScrollPresentation {
  readonly #events: { prepare(painter: Painter): void; painted(): void };
  constructor(
    sync: ConstructorParameters<typeof NativeScrollPresentation>[0],
    read: ConstructorParameters<typeof NativeScrollPresentation>[1],
    write: ConstructorParameters<typeof NativeScrollPresentation>[2],
    events: { prepare(painter: Painter): void; painted(): void },
  ) {
    super(sync, read, write);
    this.#events = events;
  }
  override prepare(root: HostNode, nodes: readonly HostNode[], painter: Painter) {
    this.#events.prepare(painter);
    return super.prepare(root, nodes, painter);
  }
  override afterPaint() {
    super.afterPaint();
    this.#events.painted();
  }
}

/** The bridge with every function of the compositor, or nothing for a host without one. */
export function compositorBridge(bridge: CompositorBridge): Required<CompositorBridge> | undefined {
  if (bridge.compositorVersion !== 1) return undefined;
  const { compositorSend, compositorResults, compositorRegions, compositorFields } = bridge;
  return {
    compositorVersion: 1,
    compositorSend: present(compositorSend, 'compositorSend').bind(bridge),
    compositorResults: present(compositorResults, 'compositorResults').bind(bridge),
    compositorRegions: present(compositorRegions, 'compositorRegions').bind(bridge),
    compositorFields: present(compositorFields, 'compositorFields').bind(bridge),
  };
}
