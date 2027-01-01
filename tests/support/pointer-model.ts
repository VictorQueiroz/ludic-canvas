// A second, separately written account of pointer routing. It walks the scene description and undoes one
// transform step at a time, and imports nothing from the runtime, so a fault in the runtime's matrices,
// clips, hit order or dispatch cannot also be a fault here.

export interface Pose {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  /** Clockwise radians. */
  turn: number;
  anchorX: number;
  anchorY: number;
}
export interface Box {
  id: string;
  /** Distinguishes the box's layer among a frame's commands. */
  tag: number;
  left: number;
  top: number;
  width: number;
  height: number;
  /** Drawn in its own layer. Only layers have a pose. */
  layer: boolean;
  pose: Pose;
  clip: boolean;
  /** What the box listens for. */
  on: 'pointer' | 'hover' | 'wheel' | 'nothing';
  block: boolean;
  disabled: boolean;
  modal: boolean;
  /** Its handlers stop events from reaching its ancestors. */
  stops: boolean;
  children: Box[];
}
export interface Modifiers {
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}
export interface Sample extends Modifiers {
  x: number;
  y: number;
}
export type Entry =
  | { kind: 'hover'; id: string; over: boolean }
  | { kind: 'release' }
  | ({
      kind: 'down' | 'move' | 'up' | 'cancel' | 'wheel';
      id: string;
      localX: number;
      localY: number;
      velocityX: number;
      velocityY: number;
    } & Modifiers);
/** From the outermost box to the box itself. */
type Path = readonly Box[];
type Point = readonly [x: number, y: number];

/** Surface to box coordinates, or nothing once any layer on the way is not on screen. */
export function toLocal(path: Path, x: number, y: number, gone: ReadonlySet<string>): Point | undefined {
  for (const box of path) {
    if (gone.has(box.id)) return;
    const { pose } = box;
    const pivotX = pose.anchorX * box.width,
      pivotY = pose.anchorY * box.height;
    const dx = x - box.left - pose.x - pivotX,
      dy = y - box.top - pose.y - pivotY;
    const length = Math.hypot(dx, dy),
      angle = Math.atan2(dy, dx) - pose.turn;
    x = (length * Math.cos(angle)) / pose.scaleX + pivotX;
    y = (length * Math.sin(angle)) / pose.scaleY + pivotY;
  }
  return [x, y];
}

/** Box to surface coordinates, for a host that reports where it shows each layer. */
export function toSurface(path: Path, x: number, y: number): Point {
  for (const box of [...path].reverse()) {
    const { pose } = box;
    const pivotX = pose.anchorX * box.width,
      pivotY = pose.anchorY * box.height;
    const dx = (x - pivotX) * pose.scaleX,
      dy = (y - pivotY) * pose.scaleY;
    const length = Math.hypot(dx, dy),
      angle = Math.atan2(dy, dx) + pose.turn;
    x = length * Math.cos(angle) + pivotX + pose.x + box.left;
    y = length * Math.sin(angle) + pivotY + pose.y + box.top;
  }
  return [x, y];
}

/** Every box with its ancestors, in paint order. */
export function paths(scene: Box, above: Path = []): Path[] {
  const path = [...above, scene];
  return [path, ...scene.children.flatMap((child) => paths(child, path))];
}
const own = (path: Path) => {
  const box = path.at(-1);
  if (!box) throw new Error('Empty path');
  return box;
};

/** How far a point is from the nearest edge that could decide a hit. */
export function clearance(scene: Box, x: number, y: number) {
  let nearest = Infinity;
  for (const path of paths(scene)) {
    const box = own(path);
    const at = toLocal(path, x, y, new Set());
    if (at)
      nearest = Math.min(
        nearest,
        ...[at[0], at[1], at[0] - box.width, at[1] - box.height].map((distance) => Math.abs(distance)),
      );
  }
  return nearest;
}

export class PointerModel {
  readonly log: Entry[] = [];
  /** Layers the host does not show. */
  readonly gone = new Set<string>();
  #scene: Box;
  #hovered: string[] = [];
  #pointer: Sample | undefined;
  #modal: string | undefined;
  #pressed = false;
  #velocity: Point = [0, 0];
  #captured: string | undefined;
  #last = new Map<string, Point>();
  constructor(scene: Box) {
    this.#scene = scene;
    this.#modal = this.#findModal();
  }
  get captured() {
    return this.#captured;
  }
  /** The scene after a frame. The pointer rests, so only what lies under it can change. */
  show(scene: Box) {
    this.#scene = scene;
    const held = this.#path(this.#captured);
    if (this.#captured !== undefined && !held) this.#let();
    // The contact began inside a modal that may have left with it, so cancel before the scope changes.
    else if (held && !toLocal(held, 0, 0, this.gone)) this.cancel();
    this.#modal = this.#findModal();
    this.#hover();
  }
  move(at: Sample, velocity: Point) {
    this.#pointer = at;
    const held = this.#path(this.#captured);
    this.#velocity = this.#pressed ? velocity : [0, 0];
    this.#send('move', held ?? this.#hit(at, 'pointer'), at, this.#velocity);
    this.#hover();
  }
  down(at: Sample) {
    this.#pointer = at;
    this.#hover();
    const target = this.#hit(at, 'pointer');
    this.#pressed = true;
    this.#velocity = [0, 0];
    this.#captured = target && own(target).id;
    this.#last.clear();
    this.#send('down', target, at, [0, 0]);
  }
  up(at: Sample, velocity: Point) {
    this.#send('up', this.#path(this.#captured), at, velocity);
    this.#let();
  }
  /** The platform took the contact away, or its layer left the screen. */
  cancel(at = this.#pointer) {
    const held = this.#path(this.#captured);
    this.#let();
    if (at) this.#send('cancel', held, at, this.#velocity);
  }
  wheel(at: Sample) {
    this.#send('wheel', this.#hit(at, 'wheel'), at, [0, 0]);
  }
  #let() {
    this.log.push({ kind: 'release' });
    this.#captured = undefined;
    this.#pressed = false;
  }
  #path(id: string | undefined) {
    return paths(this.#scene).find((path) => own(path).id === id);
  }
  /** The newest modal on screen keeps input to itself. */
  #findModal() {
    return paths(this.#scene)
      .findLast((path) => own(path).modal && toLocal(path, 0, 0, this.gone))
      ?.at(-1)?.id;
  }
  #hit({ x, y }: Sample, purpose: 'pointer' | 'hover' | 'wheel'): Path | undefined {
    const scope = this.#modal;
    for (const path of paths(this.#scene).reverse()) {
      const box = own(path);
      if (scope !== undefined && !path.some(({ id }) => id === scope)) continue;
      const wanted =
        purpose === 'wheel'
          ? box.on !== 'nothing' || box.block
          : box.on === 'pointer' || (purpose === 'hover' && box.on === 'hover');
      if (!wanted && !box.block && !box.disabled) continue;
      const covered = path.every((ancestor, index) => {
        const at = toLocal(path.slice(0, index + 1), x, y, this.gone);
        if (!at) return false;
        if (ancestor !== box && !ancestor.clip) return true;
        return at[0] >= 0 && at[1] >= 0 && at[0] <= ancestor.width && at[1] <= ancestor.height;
      });
      if (!covered) continue;
      // A wheel over a plain or disabled control still belongs to the regions around it.
      return purpose === 'wheel' || (wanted && !box.disabled) ? path : undefined;
    }
  }
  /** The listeners an event reaches: the target, then its ancestors up to an open modal. */
  #route(target: Path | undefined) {
    const scope = this.#modal;
    const route: Path[] = [];
    for (let end = target?.length ?? 0; target && end > 0; end--) {
      const path = target.slice(0, end);
      route.push(path);
      if (own(path).id === scope) break;
    }
    return route;
  }
  #hover() {
    if (!this.#pointer) return;
    const next = this.#route(this.#hit(this.#pointer, 'hover'))
      .map((path) => own(path))
      .filter((box) => box.on === 'pointer' || box.on === 'hover')
      .map((box) => box.id);
    const mounted = new Set(paths(this.#scene).map((path) => own(path).id));
    for (const id of this.#hovered)
      if (!next.includes(id) && mounted.has(id)) this.log.push({ kind: 'hover', id, over: false });
    for (const id of next) if (!this.#hovered.includes(id)) this.log.push({ kind: 'hover', id, over: true });
    this.#hovered = [
      ...this.#hovered.filter((id) => next.includes(id)),
      ...next.filter((id) => !this.#hovered.includes(id)),
    ];
  }
  #send(
    kind: 'down' | 'move' | 'up' | 'cancel' | 'wheel',
    target: Path | undefined,
    at: Sample,
    [velocityX, velocityY]: Point,
  ) {
    const { shiftKey, ctrlKey, altKey, metaKey } = at;
    for (const path of this.#route(target)) {
      const box = own(path);
      const local = toLocal(path, at.x, at.y, this.gone) ?? (kind === 'cancel' ? this.#last.get(box.id) : undefined);
      if (!local) return;
      if (kind !== 'wheel' && kind !== 'cancel') this.#last.set(box.id, local);
      if (box.disabled || (box.on !== 'pointer' && !(kind === 'wheel' && box.on === 'wheel'))) continue;
      this.log.push({
        kind,
        id: box.id,
        localX: local[0],
        localY: local[1],
        velocityX,
        velocityY,
        shiftKey,
        ctrlKey,
        altKey,
        metaKey,
      });
      if (box.stops) return;
    }
  }
}
