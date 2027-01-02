import { present } from '../../present.ts';
import type { LayerProperties } from '../../platform/contracts.ts';
import {
  poseEditorHost,
  restEditorHost,
  type EditorHost,
  type EditorPlace,
  type FieldCarrier,
} from '../field-carrier.ts';
import type { LayerAnimations } from '../../platform/layer-animations.ts';
import { intersect, layerBounds, layerTransform, type LayerTransform } from '../../platform/layer-geometry.ts';
import type { Box, HostNode } from '../../runtime/nodes.ts';
import type { PaintedLayer } from '../../runtime/presence/origin.ts';
import type { Part } from './messages.ts';
import {
  above,
  blurs,
  clocked,
  covers,
  extentOf,
  headerOf,
  join,
  reaches,
  sameBody,
  within,
  type Layers,
  type Poses,
} from './picture.ts';
import type { ToWorker } from './protocol.ts';

/** What moves or fades a layer as a whole. */
export const placing = [
  ...(['anchorX', 'anchorY', 'translateX', 'translateY'] as const),
  ...(['scaleX', 'scaleY', 'rotation', 'opacity'] as const),
];

/** A browser plays frames between which it moves in a straight line, so there are two for each refresh. */
const step = 1000 / 120;
/** How closely to follow what moves inside a layer, to find all the room it needs. */
const stride = 1000 / 60;
/** How much motion to hand over at once, and when to add more. It matters only to motion without an end. */
const horizon = 4000;
const refill = 1000;
/** The most pixels one layer may have on a canvas of its own. */
const largest = 16 * 1024 * 1024;

interface Shown {
  time: number;
  matrix: LayerTransform;
  opacity: number;
}
/** A canvas with the pixels of one layer, in the box of an editor. */
interface Surface {
  id: number;
  canvas: HTMLCanvasElement;
  part: Part;
  live: boolean;
  /** The worker has the canvas. */
  sent: boolean;
  /** Set again when the layer draws something else. */
  stale: boolean;
  /** The layer is on its way back to the picture. */
  leaving: boolean;
}
/** The motion of one layer, as the browser plays it. */
interface Motion {
  layer: PaintedLayer;
  turn: number;
  frames: Keyframe[];
  shown: readonly Shown[];
  /** The picture has changed since its way was last found free. */
  unchecked: boolean;
  start: number;
  /** When the frames run out before the motion does. */
  until: number;
  matrix: string;
  opacity: number;
  surface?: Surface | undefined;
}

const css = (matrix: LayerTransform) => `matrix(${matrix.map((value) => +value.toFixed(6)).join(',')})`;
const identity: LayerTransform = [1, 0, 0, 1, 0, 0];
const scaleOf = ([a, b, c, d]: LayerTransform) => Math.sqrt(Math.abs(a * d - b * c));

/** Puts a layer's pixels under all of its editors. The box of an editor that is no longer placed, because it is
 * hidden for example, does not follow the layer. */
function hold(canvas: HTMLCanvasElement, boxes: readonly HTMLElement[]) {
  const lowest = boxes.reduce((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING ? b : a));
  if (canvas.parentElement !== lowest) lowest.prepend(canvas);
}

const holds = (a: Part, b: Part) =>
  a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height;

interface Around {
  layer: PaintedLayer;
  /** The opacity that the layer gives its content but that `paintedOpacity` leaves out. */
  withheld: number;
}
/** From the layer a node is drawn in to the outermost one. */
function layersOf(node: HostNode): Around[] {
  const layers: PaintedLayer[] = [];
  for (let at: HostNode | undefined = node; at; at = at.parent) {
    if (at !== node && at.scrollLayer) layers.push(at.scrollLayer);
    if (at.layerMatrix && at.paintedLayer) layers.push(at.paintedLayer);
  }
  return layers.map((layer, i) => {
    const hosted = layer.alpha === (layers[i + 1]?.alpha ?? 1);
    return { layer, withheld: hosted ? layer.props.opacity : 1 };
  });
}

/** Moves text fields and the pixels around them together, with one animation of the browser. */
export class CompositorFields implements FieldCarrier {
  readonly #motion: LayerAnimations;
  readonly #send: (
    message: Extract<ToWorker, { type: 'carry' | 'hand-over' | 'drop' }>,
    transfer?: Transferable[],
  ) => void;
  #layers: Layers = new Map();
  #images: readonly number[] = [];
  /** Rises with every change of motion. */
  #turn = 0;
  readonly #moving = new Map<number, Motion>();
  readonly #leaving = new Map<number, Surface>();
  /** The boxes of the editors that each layer was placed with in this frame. */
  readonly #placed = new Map<number, HTMLElement[]>();
  readonly #answers = new Map<number, boolean>();
  readonly #playing = new WeakMap<HTMLElement, Animation>();
  #ids = 0;

  constructor(
    motion: LayerAnimations,
    send: (message: Extract<ToWorker, { type: 'carry' | 'hand-over' | 'drop' }>, transfer?: Transferable[]) => void,
  ) {
    this.#motion = motion;
    this.#send = send;
  }

  /** Follows a picture that was sent. */
  submitted(layers: Layers, images: readonly number[], moved: boolean) {
    const before = this.#layers;
    const other = images.length !== this.#images.length || images.some((id, i) => id !== this.#images[i]);
    for (const [id, motion] of this.#moving) {
      motion.unchecked = true;
      if (motion.surface && (other || !sameBody(before, layers, id))) motion.surface.stale = true;
    }
    this.#answers.clear();
    this.#layers = layers;
    this.#images = images;
    if (moved) this.#turn++;
  }
  /** Whether a layer with editors may move by itself. If not, the page moves it, and both stop with the page. */
  carries(id: number): boolean {
    // The painter asks for every such layer in each paint, and little of this changes at rest.
    if (this.#motion.running() || this.#moving.size || !this.#answers.has(id)) this.#answers.set(id, this.#free(id));
    return this.#answers.get(id) ?? true;
  }
  #free(id: number) {
    const layers = this.#layers;
    if (!layers.has(id)) return true;
    if (blurs(layers, id)) return false;
    // One browser animation moves an editor, so only one layer around it may move.
    for (let up = layers.get(id)?.parent; up; up = layers.get(up)?.parent)
      if (this.#motion.restsAt(up, placing) > -Infinity) return false;
    for (const other of this.#moving.keys()) if (other !== id && within(layers, other, id)) return false;
    const extent = extentOf(layers, id, this.#now);
    if (!extent) return true;
    const room = extentOf(layers, id, this.#ahead);
    if (room && room.w * room.h * 4 > largest) return false;
    return !covers(layers, id, this.#onSurface(id, extent), this.#now);
  }
  reset() {
    for (const { surface } of this.#moving.values()) if (surface) this.#remove(surface);
    for (const surface of this.#leaving.values()) this.#remove(surface);
    this.#moving.clear();
    this.#leaving.clear();
    this.#answers.clear();
    this.#layers = new Map();
    this.#images = [];
  }
  /** The worker has filled a new canvas with nothing. It takes the layer over once that is on the screen. */
  prepared(id: number) {
    requestAnimationFrame(() => requestAnimationFrame(() => this.#send({ type: 'hand-over', id })));
  }
  /** The worker draws the layer in its picture again. */
  dropped(id: number) {
    const surface = this.#leaving.get(id);
    surface?.canvas.remove();
    this.#leaving.delete(id);
  }

  /** Whether some editor is not where the painter put it. */
  get moving() {
    return this.#moving.size > 0;
  }
  place(node: HostNode, host: EditorHost): EditorPlace {
    const chain = layersOf(node);
    const at = chain.findLastIndex(({ layer }) => this.#carried(layer.id));
    const found = chain[at];
    if (!found) {
      restEditorHost(host);
      this.#playing.delete(host.box);
      // A layer that the worker may move keeps its opacity to itself.
      const faded = chain.reduce((all, { layer, withheld }) => (layer.id === node.id ? all : all * withheld), 1);
      return { box: node.abs, clip: node.clip, opacity: node.paintedOpacity * faded };
    }
    const motion = this.#follow(found.layer, chain.slice(at + 1));
    const boxes = this.#placed.get(found.layer.id);
    if (boxes) boxes.push(host.box);
    else this.#placed.set(found.layer.id, [host.box]);
    poseEditorHost(host, found.layer.clip, motion.matrix, motion.opacity);
    this.#play(host.box, motion);
    return this.#inside(node, chain.slice(0, at), found.layer);
  }
  placed() {
    for (const [id, motion] of this.#moving) {
      const boxes = this.#placed.get(id);
      if (boxes && motion.surface && this.#shows(motion.surface)) hold(motion.surface.canvas, boxes);
      if (boxes && this.#motion.restsAt(id, placing) > -Infinity) {
        this.#recheck(motion);
        this.#refresh(id, motion);
      } else this.#leave(id, motion);
    }
    this.#placed.clear();
  }

  #at(time: number): Poses {
    return (id, header) => [this.#pose(id, headerOf(header), time).matrix];
  }
  readonly #now: Poses = (id, header) => this.#at(performance.now())(id, header);
  /** Everywhere a layer will be while its motion is handed over. */
  readonly #ahead: Poses = (id, header) => {
    const now = performance.now();
    const left = Math.min(this.#motion.restsAt(id, placing) - now, horizon);
    const props = headerOf(header);
    const count = left > 0 ? Math.ceil(left / stride) : 0;
    return Array.from(
      { length: count + 1 },
      (_, i) => this.#pose(id, props, now + (count && (left * i) / count)).matrix,
    );
  };
  /** In device pixels, as the headers of layers are. */
  #pose(id: number, props: LayerProperties, time: number, dpr = 1, parent?: LayerTransform): Shown {
    const shown = { ...props };
    for (const property of placing) {
      const value = this.#motion.ahead(id, property, time);
      if (typeof value === 'number') shown[property] = value;
    }
    return { time, matrix: layerTransform(shown, dpr, parent), opacity: Math.max(0, Math.min(1, shown.opacity)) };
  }
  #onSurface(id: number, box: Box) {
    for (let at: number | undefined = id; at; at = this.#layers.get(at)?.parent) {
      const header = this.#layers.get(at)?.header;
      const [pose] = header ? this.#now(at, header) : [];
      if (pose) box = layerBounds(pose, box);
    }
    return box;
  }
  #carried(id: number) {
    if (this.#motion.restsAt(id, placing) > -Infinity) return true;
    const surface = this.#moving.get(id)?.surface;
    return !!surface && this.#shows(surface);
  }
  /** Whether the page still needs a canvas. One on its way back stays until the picture holds the layer again. */
  #shows(surface: Surface) {
    return !surface.leaving || this.#leaving.has(surface.id);
  }
  /** What the browser has to play for a layer, made once for all of its editors. */
  #follow(layer: PaintedLayer, outside: readonly Around[]): Motion {
    const old = this.#moving.get(layer.id);
    const now = performance.now();
    const end = this.#motion.restsAt(layer.id, placing);
    const same = old && old.turn === this.#turn && old.layer === layer;
    if (same && (end === -Infinity || old.until === end || old.until - now > refill)) return old;
    const until = Math.min(end, now + horizon);
    const outer = outside[0]?.layer;
    const around = outside.reduce((all, { withheld }) => all * withheld, outer?.alpha ?? 1);
    const at = (time: number) => {
      const { matrix, opacity } = this.#pose(layer.id, layer.props, time, layer.dpr, outer?.matrix);
      return { time, matrix, opacity: opacity * around };
    };
    const count = end === -Infinity ? 0 : Math.max(1, Math.ceil((until - now) / step));
    const shown = Array.from({ length: count + 1 }, (_, i) => at(now + (count && ((until - now) * i) / count)));
    const last = present(shown.at(-1), 'frame');
    const motion: Motion = {
      layer,
      turn: this.#turn,
      shown,
      unchecked: false,
      frames: count ? shown.map(({ matrix, opacity }) => ({ transform: css(matrix), opacity })) : [],
      ...{ start: now, until, matrix: css(last.matrix), opacity: last.opacity },
      ...(old?.surface && { surface: old.surface }),
    };
    this.#moving.set(layer.id, motion);
    if (count) this.#cover(layer, motion, shown);
    return motion;
  }
  /** Gives a layer that starts to move a canvas, unless something is drawn over its way. */
  #cover(layer: PaintedLayer, motion: Motion, shown: readonly Shown[]) {
    const scale = Math.min(2, Math.max(1, ...shown.map(({ matrix }) => scaleOf(matrix))));
    const part = this.#partOf(layer.id, scale);
    const before = motion.surface?.leaving ? undefined : motion.surface;
    if (!part) return;
    if (!this.#fits(layer, part, shown)) {
      if (before) this.#drop(before);
      return;
    }
    if (before) {
      if (scale > before.part.scale || !holds(before.part, part)) Object.assign(before, { part, stale: true });
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    canvas.dataset.ludicCanvas = 'layer';
    canvas.setAttribute('aria-hidden', 'true');
    motion.surface = { id: ++this.#ids, canvas, part, live: false, sent: false, stale: true, leaving: false };
  }
  /** Whether a layer can have a canvas, which lies over everything in the picture, all the way. */
  #fits({ id, dpr, clip }: PaintedLayer, part: Part, shown: readonly Shown[]) {
    if (blurs(this.#layers, id) || part.width * part.height * part.scale * part.scale * 4 > largest) return false;
    const whole = { x: part.x / dpr, y: part.y / dpr, w: part.width / dpr, h: part.height / dpr };
    const way = shown.flatMap(({ time, matrix }) => {
      const box = layerBounds(matrix, whole);
      const seen = clip ? intersect(box, clip) : box;
      const area = { x: seen.x * dpr, y: seen.y * dpr, w: seen.w * dpr, h: seen.h * dpr };
      return area.w > 0 && area.h > 0 ? [{ time, area }] : [];
    });
    const all = way.reduce<Box | undefined>((sum, { area }) => join(sum, area), undefined);
    if (!all) return true;
    // Most of a picture is nowhere near. Only the rest is worth following in time.
    return !above(this.#layers, id, this.#ahead)
      .filter((item) => reaches(this.#layers, item, all, this.#ahead))
      .some((item) => way.some(({ time, area }) => reaches(this.#layers, item, area, this.#at(time))));
  }
  /** Gives the canvas up if the picture has changed so that the rest of the way is no longer free. */
  #recheck(motion: Motion) {
    const { layer, surface, shown } = motion;
    if (!motion.unchecked) return;
    motion.unchecked = false;
    const part = surface && !surface.leaving && this.#partOf(layer.id, surface.part.scale);
    const now = performance.now() - step;
    if (
      part &&
      !this.#fits(
        layer,
        part,
        shown.filter(({ time }) => time >= now),
      )
    )
      this.#drop(surface);
  }
  /** All that a layer draws from now on, on whole pixels so that it looks the same at rest. */
  #partOf(id: number, scale: number): Part | undefined {
    const extent = extentOf(this.#layers, id, this.#ahead);
    if (!extent) return;
    const x = Math.floor(extent.x);
    const y = Math.floor(extent.y);
    return { x, y, width: Math.ceil(extent.x + extent.w) - x, height: Math.ceil(extent.y + extent.h) - y, scale };
  }
  /** Has the worker draw a canvas that is new or out of date. */
  #refresh(id: number, { surface, layer }: Motion) {
    if (!surface?.stale || surface.leaving) return;
    surface.stale = false;
    const part = this.#partOf(id, surface.part.scale);
    if (!part) {
      // With nothing to draw, the canvas would keep its last pixels.
      this.#drop(surface);
      return;
    }
    surface.part = part;
    const { x, y } = part;
    surface.live =
      clocked(this.#layers, id) ||
      [...this.#layers.keys()].some(
        (inner) => inner !== id && this.#motion.restsAt(inner, placing) > -Infinity && within(this.#layers, inner, id),
      );
    const { canvas, live } = surface;
    const unit = 1 / layer.dpr;
    canvas.style.cssText =
      `position:absolute;display:block;margin:0;padding:0;border:0;max-width:none;max-height:none;pointer-events:none;` +
      `left:${x * unit}px;top:${y * unit}px;width:${part.width * unit}px;height:${part.height * unit}px`;
    const message = { type: 'carry', id: surface.id, layer: id, part, live } as const;
    if (surface.sent) {
      this.#send(message);
      return;
    }
    surface.sent = true;
    const offscreen = canvas.transferControlToOffscreen();
    this.#send({ ...message, canvas: offscreen }, [offscreen]);
  }
  #drop(surface: Surface) {
    if (surface.leaving) return;
    surface.leaving = true;
    if (!surface.sent) {
      surface.canvas.remove();
      return;
    }
    this.#leaving.set(surface.id, surface);
    this.#send({ type: 'drop', id: surface.id });
  }
  #leave(id: number, { surface }: Motion) {
    if (surface) this.#drop(surface);
    if (surface && this.#leaving.has(surface.id) && this.#placed.has(id)) return;
    this.#moving.delete(id);
  }
  #remove(surface: Surface) {
    surface.canvas.remove();
    if (surface.sent && !surface.leaving) this.#send({ type: 'drop', id: surface.id });
  }
  #play(box: HTMLElement, motion: Motion) {
    const old = this.#playing.get(box);
    if (!motion.frames.length) {
      old?.cancel();
      this.#playing.delete(box);
      return;
    }
    if (old && old.startTime === motion.start) return;
    const animation = box.animate(motion.frames, { duration: motion.until - motion.start, fill: 'both' });
    animation.startTime = motion.start;
    this.#playing.set(box, animation);
    old?.cancel();
  }
  /** Where an editor is in the layer that moves, and what of it that layer shows. */
  #inside(node: HostNode, inner: readonly Around[], outer: PaintedLayer): EditorPlace {
    const matrices = new Map<number | undefined, LayerTransform>([[outer.id, identity]]);
    let matrix: LayerTransform | undefined;
    let opacity = node.paintedOpacity / (outer.alpha || 1);
    for (const { layer, withheld } of [...inner].reverse()) {
      matrix = layerTransform(layer.props, layer.dpr, matrix);
      matrices.set(layer.id, matrix);
      if (layer.id !== node.id) opacity *= withheld;
    }
    // Its own layer is the one that moves, and fades it already.
    if (outer.id === node.id) opacity = 1;
    const boxOf = (of: HostNode) => {
      const space = matrices.get(of.hitLayer);
      return space && of.layerBox && layerBounds(space, of.layerBox);
    };
    let clip: Box | undefined;
    for (let parent = node.parent; parent && matrices.has(parent.hitLayer); parent = parent.parent) {
      const overflow = parent.props.style?.overflow;
      const box = overflow === 'hidden' || overflow === 'scroll' ? boxOf(parent) : undefined;
      if (box) clip = clip ? intersect(clip, box) : box;
    }
    return { box: boxOf(node) ?? node.abs, clip, opacity };
  }
}
