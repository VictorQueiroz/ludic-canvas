import { relativeBounds, type LayerTransform } from '../../platform/layer-geometry.ts';

/** Shared by every origin painted into this layer. Units are the inline
 * scale baked into its display list, excluding the compositor transform. */
export interface LayerSpace {
  id: number;
  matrix: LayerTransform;
  parent?: LayerSpace;
  units: number;
}

export interface Origin {
  x: number;
  y: number;
  now: number;
  space?: LayerSpace;
}

/** Freeze the exit in the nearest surviving layer, not in surface space:
 * a moving ancestor must still carry it. On promotion/demotion, convert
 * through the old and new ancestor poses, including any change in units
 * when a placement-only layer starts or stops compositing its scale. */
export function rebase(origin: Origin, space: LayerSpace | undefined) {
  let previous = origin.space;
  let current = space;
  if (previous?.id !== current?.id) {
    // Promotions can occur both above and below a surviving layer in one
    // commit, so matching by layer depth can skip the moving ancestor.
    const ancestors = new Map<number, LayerSpace>();
    for (let old = previous; old; old = old.parent) ancestors.set(old.id, old);
    while (current && !ancestors.has(current.id)) current = current.parent;
    previous = current && ancestors.get(current.id);
  }
  if (previous !== origin.space || current !== space || previous?.units !== current?.units) {
    const local = relativeBounds(previous?.matrix, origin.space?.matrix, { x: origin.x, y: origin.y, w: 0, h: 0 });
    const ratio = (current?.units ?? 1) / (previous?.units ?? 1);
    const { x, y } = relativeBounds(space?.matrix, current?.matrix, {
      x: local.x * ratio,
      y: local.y * ratio,
      w: 0,
      h: 0,
    });
    // A collapsed host layer has no inverse. Keep the last valid space
    // until it can be projected again rather than caching NaN coordinates.
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    origin.x = x;
    origin.y = y;
  }
  origin.space = space;
}
