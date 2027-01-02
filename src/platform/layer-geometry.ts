import type { Box, HostNode } from '../runtime/nodes.ts';
import type { LayerProperties } from './contracts.ts';

/** Layer-local to surface CSS coordinates: (a*x+c*y+tx, b*x+d*y+ty). */
export type LayerTransform = readonly [a: number, b: number, c: number, d: number, tx: number, ty: number];
export type PresentedTransforms = Readonly<Record<number, LayerTransform>>;

/** Compose device-pixel placement with the parent's CSS-space transform. */
export function layerTransform(layer: LayerProperties, dpr: number, parent?: LayerTransform): LayerTransform {
  const sin = Math.sin(layer.rotation),
    cos = Math.cos(layer.rotation);
  const a = cos * layer.scaleX,
    b = sin * layer.scaleX,
    c = -sin * layer.scaleY,
    d = cos * layer.scaleY;
  const x = layer.anchorX * layer.w,
    y = layer.anchorY * layer.h;
  const tx = (layer.x + layer.translateX + x - a * x - c * y) / dpr;
  const ty = (layer.y + layer.translateY + y - b * x - d * y) / dpr;
  if (!parent) return [a, b, c, d, tx, ty];
  const [p, q, r, s, u, v] = parent;
  return [p * a + r * b, q * a + s * b, p * c + r * d, q * c + s * d, p * tx + r * ty + u, q * tx + s * ty + v];
}

/** Axis-aligned envelope for host surfaces, not for testing rotated hit targets. */
export function layerBounds([a, b, c, d, tx, ty]: LayerTransform, box: Box): Box {
  const x = a * box.x + c * box.y + tx,
    y = b * box.x + d * box.y + ty;
  const wx = a * box.w,
    wy = b * box.w,
    hx = c * box.h,
    hy = d * box.h;
  return {
    x: x + Math.min(0, wx) + Math.min(0, hx),
    y: y + Math.min(0, wy) + Math.min(0, hy),
    w: Math.abs(wx) + Math.abs(hx),
    h: Math.abs(wy) + Math.abs(hy),
  };
}

/** A layer that disappeared or collapsed on the compositor is not hittable. */
export function unproject(matrix: LayerTransform | undefined, x: number, y: number) {
  if (!matrix) return;
  const [a, b, c, d, tx, ty] = matrix;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || det === 0) return;
  const dx = x - tx,
    dy = y - ty;
  const localX = (d * dx - c * dy) / det,
    localY = (a * dy - b * dx) / det;
  if (Number.isFinite(localX) && Number.isFinite(localY)) return { x: localX, y: localY };
}

export function intersect(a: Box, b: Box): Box {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x),
    h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y),
  };
}

export type Point = { x: number; y: number };

// Clip one convex polygon edge at a time. Boundary contact alone has no area.
function clipEdge(points: Point[], distance: (p: Point) => number) {
  let a = points.at(-1);
  if (!a) return points;
  const out: Point[] = [];
  for (const b of points) {
    const start = distance(a),
      end = distance(b);
    const wasInside = start > 0,
      inside = end > 0;
    if (wasInside !== inside) {
      const t = start / (start - end);
      out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    }
    if (inside) out.push(b);
    a = b;
  }
  return out;
}

/** What is left of a convex polygon without another one, as convex pieces. */
export function subtract(points: Point[], cut: Point[]): Point[][] {
  const edges = cut.map((p, i) => [p, cut[(i + 1) % cut.length] ?? p] as const);
  const turn = Math.sign(edges.reduce((sum, [p, q]) => sum + p.x * q.y - q.x * p.y, 0));
  if (!turn) return [points];
  const pieces: Point[][] = [];
  let rest = points;
  for (const [p, q] of edges) {
    const within = ({ x, y }: Point) => turn * ((q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x));
    const outside = clipEdge(rest, (point) => -within(point));
    if (outside.length) pieces.push(outside);
    rest = clipEdge(rest, within);
  }
  // Apart from each other, the pieces would be the same polygon in parts.
  return rest.length ? pieces : [points];
}

/** Whether any of a box shows. */
export const overlapsPresentedClips = (node: HostNode, box: Box, transforms: PresentedTransforms) =>
  presentedOutline(node, box, transforms).length > 0;

/** Keep the surviving polygon across clips: a rotated rectangle can overlap
 * each ancestor separately without overlapping their intersection. In surface coordinates. */
export function presentedOutline(node: HostNode, box: Box, transforms: PresentedTransforms): Point[] {
  let space = node.hitLayer === undefined ? identity : transforms[node.hitLayer];
  if (!space) return [];
  const { x, y, w, h } = box;
  let points = [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
  for (let parent = node.parent; parent; parent = parent.parent) {
    const overflow = parent.props.style?.overflow;
    if (overflow !== 'hidden' && overflow !== 'scroll') continue;
    const clip = parent.hitLayer === undefined ? parent.abs : parent.layerBox;
    const target = parent.hitLayer === undefined ? identity : transforms[parent.hitLayer];
    if (!target || !clip || clip.w <= 0 || clip.h <= 0) return [];
    if (space !== target) {
      const [a, b, c, d, tx, ty] = space;
      for (const [i, p] of points.entries()) {
        const local = unproject(target, a * p.x + c * p.y + tx, b * p.x + d * p.y + ty);
        if (!local) return [];
        points[i] = local;
      }
      space = target;
    }
    points = clipEdge(points, (p) => p.x - clip.x);
    points = clipEdge(points, (p) => clip.x + clip.w - p.x);
    points = clipEdge(points, (p) => p.y - clip.y);
    points = clipEdge(points, (p) => clip.y + clip.h - p.y);
    if (!points.length) return [];
  }
  const [a, b, c, d, tx, ty] = space;
  return points.map(({ x, y }) => ({ x: a * x + c * y + tx, y: b * x + d * y + ty }));
}

type Presentation = { matrix: LayerTransform; abs: Box; clip: Box | undefined };

/** Project host rectangles in parent-first paint order. Never overwrite the painter's
 * original geometry: a retained frame may outlive the host's temporary transform. */
export function projectLayers(nodes: readonly HostNode[], transforms: PresentedTransforms) {
  const result = new Map<HostNode, Presentation>();
  for (const node of nodes) {
    if (node.hitLayer === undefined || !node.layerBox) continue;
    const matrix = transforms[node.hitLayer];
    if (!matrix || !unproject(matrix, 0, 0)) continue;
    const parent = node.parent;
    const geometry = parent?.hitLayer === undefined ? parent : result.get(parent);
    if (parent && !geometry) continue;
    let clip = geometry?.clip;
    const overflow = parent?.props.style?.overflow;
    if (geometry && (overflow === 'hidden' || overflow === 'scroll'))
      clip = clip ? intersect(clip, geometry.abs) : geometry.abs;
    result.set(node, { matrix, abs: layerBounds(matrix, node.layerBox), clip });
  }
  return result;
}

const identity: LayerTransform = [1, 0, 0, 1, 0, 0];

// Inverse viewport multiplied by target. Both matrices have already
// passed the non-singularity check in projectLayers.
export function relativeBounds(viewport: LayerTransform = identity, target: LayerTransform = identity, box: Box) {
  if (viewport === target) return box;
  const [a, b, c, d, x, y] = viewport;
  const [e, f, g, h, u, v] = target;
  const det = a * d - b * c;
  return layerBounds(
    [
      (d * e - c * f) / det,
      (a * f - b * e) / det,
      (d * g - c * h) / det,
      (a * h - b * g) / det,
      (d * (u - x) - c * (v - y)) / det,
      (a * (v - y) - b * (u - x)) / det,
    ],
    box,
  );
}

export function verticalRange(viewport: LayerTransform = identity, target: LayerTransform = identity, box: Box) {
  const { y, h } = relativeBounds(viewport, target, box);
  return { top: y, bottom: y + h };
}
