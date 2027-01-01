import { compose, correction, identity, type Correction } from './affine.ts';
import type { Box, HostNode } from '../nodes.ts';
import { horizontal } from '../scroll-axis.ts';
import type { LayerProperties } from '../../platform/contracts.ts';
import { layerTransform, relativeBounds, type LayerTransform } from '../../platform/layer-geometry.ts';

/** Shared by every origin painted into this layer. Units are the inline
 * scale baked into its display list, excluding the compositor transform. */
export interface LayerSpace {
  id: number;
  group: boolean;
  matrix: LayerTransform;
  parent?: LayerSpace;
  units: number;
  props: LayerProperties;
  dpr: number;
}

/** The space a layer gives the nodes painted in it. */
export interface PaintedLayer extends LayerSpace {
  alpha: number;
  scale: number;
  clip: Box | undefined;
  cull: Box | undefined;
  omitIfEmpty: boolean;
  /** The host scrolls a region by moving this layer. */
  scrolls?: boolean;
  /** Where input stopped the host's scroll. The host moves on until it gets the next frame. */
  held?: Partial<LayerProperties>;
}
const sameBox = (a: Box | undefined, b: Box | undefined) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);
const placement = [
  'x',
  'y',
  'w',
  'h',
  'anchorX',
  'anchorY',
  'opacity',
  'scaleX',
  'scaleY',
  'rotation',
  'cornerRadius',
  'clip',
] as const satisfies readonly (keyof LayerProperties)[];
/** Whether everything in the layer would be painted alike. A parent that stayed the same is the same object. */
export function samePaintedLayer(a: PaintedLayer, b: PaintedLayer) {
  return (
    sameContent(a, b) &&
    a.matrix.every((value, i) => value === b.matrix[i]) &&
    a.props.translateX === b.props.translateX &&
    a.props.translateY === b.props.translateY
  );
}
/** Whether the layers hold the same commands, wherever each one has been moved to. */
export function sameContent(a: PaintedLayer, b: PaintedLayer) {
  return (
    a.id === b.id &&
    a.group === b.group &&
    a.parent === b.parent &&
    a.units === b.units &&
    a.dpr === b.dpr &&
    a.alpha === b.alpha &&
    a.scale === b.scale &&
    a.omitIfEmpty === b.omitIfEmpty &&
    sameBox(a.clip, b.clip) &&
    sameBox(a.cull, b.cull) &&
    placement.every((key) => a.props[key] === b.props[key])
  );
}

export interface Origin {
  x: number;
  y: number;
  now: number;
  scale: number;
  /** Actual layout displacement before scaling, independent of the model transform. */
  moveX?: number;
  moveY?: number;
  suppressed?: boolean;
  correction?: Correction;
  wrappers?: number[];
  attachment?: { x: number; y: number; scale: number };
  space?: LayerSpace;
  line?: { w: number; h: number };
  /** `y` is the offset along the region's axis, horizontal when `across`. */
  scroll?: { y: number; scale: number; layer: number | undefined; anchorShift?: number; across?: boolean };
}

// The layout origin is frozen, but surviving scroll regions continue to
// carry their content. Use accepted offsets (not a virtual window's changing
// origin) and convert each delta in the space where it was last painted.
// A surviving layer already carries all movement outside its own space.
function addScroll(point: { x: number; y: number }, node: HostNode, layer: number | undefined) {
  for (let p = node.parent; p; p = p.parent) {
    const basis = p.shownOrigin?.scroll;
    if (basis && basis.layer === layer && !p.retained && p.props.style?.overflow === 'scroll') {
      // Preserving a viewport anchor changes both row positions and scroll
      // offsets. Removed rows no longer have a live layout to cancel that
      // displacement, so carry only the user-driven portion of the delta.
      const shift = (p.anchorShift ?? 0) - (basis.anchorShift ?? 0);
      if (Boolean(basis.across) === horizontal(p))
        point[basis.across ? 'x' : 'y'] += (basis.y - p.paintedScrollY + shift) * basis.scale;
    }
  }
}

/** Keep a child which started exiting first attached to its retiring parent.
 * Its last placement can differ from the live parent after a reflow. Store
 * that difference in content units so the inherited position carries scroll,
 * tile projection and the parent's own exit exactly once. */
export function placeExit(
  node: HostNode,
  origin: Origin,
  x: number,
  y: number,
  scale: number,
  space: LayerSpace | undefined,
  tile?: { x: number; y: number },
) {
  if (node.parent?.retained) {
    const offset = origin.attachment;
    origin.x = x + (offset?.x ?? 0) * scale;
    origin.y = y + (offset?.y ?? 0) * scale;
    origin.scale = (offset?.scale ?? 1) * scale;
    origin.space = space;
    return;
  }
  rebase(node, origin, space, tile);
  origin.attachment =
    scale > 0 && (origin.x !== x || origin.y !== y || origin.scale !== scale)
      ? { x: (origin.x - x) / scale, y: (origin.y - y) / scale, scale: origin.scale / scale }
      : undefined;
}

/** Freeze the exit in the nearest surviving layer, not in surface space:
 * a moving ancestor must still carry it. On promotion/demotion, convert
 * through the old and new ancestor poses, including any change in units
 * when a placement-only layer starts or stops compositing its scale. */
function rebase(node: HostNode, origin: Origin, space: LayerSpace | undefined, tile?: { x: number; y: number }) {
  let previous = origin.space;
  let current = space;
  if (previous?.id !== current?.id || previous?.group !== current?.group) {
    // Promotions can occur both above and below a surviving layer in one
    // commit, so matching by layer depth can skip the moving ancestor.
    const ancestors = new Map<number, LayerSpace>();
    for (let old = previous; old; old = old.parent) ancestors.set(old.id, old);
    // A placement-only record can survive under the same id after
    // the grouped transform disappears. It is not the same space.
    while (current && ancestors.get(current.id)?.group !== current.group) current = current.parent;
    previous = current && ancestors.get(current.id);
  }
  if (previous !== origin.space || current !== space || previous?.units !== current?.units || (!current && tile)) {
    // Compose only the departing branch. Its submitted world matrices may
    // predate delegated samples captured independently at withdrawal.
    let local = { x: origin.x, y: origin.y, w: 0, h: 0 };
    let uniform = 1;
    let departed = origin.correction?.axes ?? identity;
    let entered = identity;
    for (let old = origin.space; old && old !== previous; old = old.parent) {
      addScroll(local, node, old.id);
      const matrix = layerTransform(old.props, old.dpr);
      local = relativeBounds(undefined, matrix, local);
      departed = compose(matrix, departed);
      uniform *= Math.sqrt(old.props.scaleX * old.props.scaleY);
    }
    for (let added = space; added && added !== current; added = added.parent) {
      entered = compose(layerTransform(added.props, added.dpr), entered);
      uniform /= Math.sqrt(added.props.scaleX * added.props.scaleY);
    }
    addScroll(local, node, previous?.id);
    if (!current && tile) {
      local.x -= tile.x;
      local.y -= tile.y;
    }
    const ratio = (current?.units ?? 1) / (previous?.units ?? 1);
    const { x, y } = relativeBounds(space?.matrix, current?.matrix, {
      x: local.x * ratio,
      y: local.y * ratio,
      w: 0,
      h: 0,
    });
    // A collapsed host layer has no inverse. Keep the last valid space
    // until it can be projected again rather than caching NaN coordinates.
    const scale = origin.scale * uniform * ratio;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(scale)) return;
    if (previous !== origin.space || current !== space) origin.correction = correction(departed, entered, uniform);
    origin.scale = scale;
    origin.x = x;
    origin.y = y;
  } else addScroll(origin, node, previous?.id);
  origin.space = space;
}
