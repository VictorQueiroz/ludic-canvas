import type { HostNode } from '../runtime/nodes.ts';
import { setScrollPosition } from '../scroll.ts';
import type { projectLayers } from './layer-geometry.ts';
import { horizontal, maxScroll, viewportOf } from '../runtime/scroll-axis.ts';

type Point = { x: number; y: number };
type Projection = ReturnType<typeof projectLayers>;
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const normal = ({ x, y }: Point) => ({ x: -y, y: x });
const move = (polygon: Point[], axis: Point, by: number) =>
  polygon.map(({ x, y }) => ({ x: x + axis.x * by, y: y + axis.y * by }));

function corners(node: HostNode, projected: Projection) {
  const shown = projected.get(node);
  const { x, y, w, h } = (shown && node.layerBox) ?? node.abs;
  const [a, b, c, d, tx, ty] = shown?.matrix ?? [1, 0, 0, 1, 0, 0];
  const point = (u: number, v: number) => ({ x: a * u + c * v + tx, y: b * u + d * v + ty });
  const box = [point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h)];
  return a * d < b * c ? box.reverse() : box;
}

// Intersecting two clip edges at the same corner can give slightly different
// vertices. Allow a few rounding steps at this coordinate scale, not a fixed
// CSS-pixel cutoff that would discard a small but distinct transformed box.
function resolution(polygon: Point[]) {
  let scale = 0;
  for (const { x, y } of polygon) scale = Math.max(scale, Math.abs(x), Math.abs(y));
  return 8 * Number.EPSILON * scale;
}

// Every edge of a convex polygon bounds one inward-facing half-plane.
function edges(polygon: Point[]) {
  const result: { axis: Point; min: number }[] = [];
  const tolerance = resolution(polygon);
  let before = polygon.at(-1);
  if (!before) return result;
  for (const point of polygon) {
    const axis = normal({ x: point.x - before.x, y: point.y - before.y });
    if (Math.max(Math.abs(axis.x), Math.abs(axis.y)) > tolerance) result.push({ axis, min: dot(axis, point) });
    before = point;
  }
  return result;
}

function clip(polygon: Point[], planes: ReturnType<typeof edges>) {
  for (const { axis, min } of planes) {
    let a = polygon.at(-1);
    if (!a) break;
    const next: Point[] = [];
    let da = dot(axis, a) - min;
    for (const b of polygon) {
      const db = dot(axis, b) - min;
      if (da * db < 0) {
        const t = da / (da - db);
        next.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      }
      if (db >= 0) next.push(b);
      a = b;
      da = db;
    }
    polygon = next;
  }
  return polygon;
}

function hasArea(polygon: Point[]) {
  // Test triangles relative to a vertex to avoid cancellation between
  // large absolute coordinates. A shared edge has no resolvable height.
  const origin = polygon[0];
  if (!origin || polygon.length < 3) return false;
  const tolerance = resolution(polygon);
  for (let i = 2; i < polygon.length; i++) {
    const a = polygon[i - 1],
      b = polygon[i];
    if (!a || !b) break;
    const ax = a.x - origin.x,
      ay = a.y - origin.y;
    const bx = b.x - origin.x,
      by = b.y - origin.y;
    const span = Math.max(Math.abs(ax), Math.abs(ay), Math.abs(bx), Math.abs(by));
    if (ax * by - ay * bx > tolerance * span) return true;
  }
  return false;
}

function range(polygon: Point[], axis: Point) {
  const values = polygon.map((p) => dot(axis, p));
  return { low: Math.min(...values), high: Math.max(...values) };
}

// Sweep the visible polygon over the viewport's legal travel. Each edge
// moves to its furthest extent, with two new sides parallel to the travel.
function sweep(window: Point[], direction: Point, start: number, end: number) {
  const planes = edges(window);
  if (start || end) {
    for (const edge of planes) {
      const speed = dot(edge.axis, direction);
      edge.min += Math.min(start * speed, end * speed);
    }
    const axis = normal(direction);
    const { low, high } = range(window, axis);
    planes.push({ axis, min: low }, { axis: { x: -axis.x, y: -axis.y }, min: -high });
  }
  return planes;
}

// Find scroll deltas for which no edge of either polygon separates the two.
// Prefer the least movement that fits the target; if a mask prevents a full
// fit, keep a positive area visible rather than merely touching an edge.
function revealDelta(target: Point[], window: Point[], direction: Point, start: number, end: number) {
  let low = -Infinity,
    high = Infinity,
    fitLow = -Infinity,
    fitHigh = Infinity;
  for (const { axis } of [...edges(window), ...edges(target)]) {
    const speed = dot(axis, direction);
    if (Math.abs(speed) <= 1e-12 * Math.hypot(axis.x, axis.y)) continue;
    const a = range(target, axis);
    const b = range(window, axis);
    const first = (a.low - b.high) / speed;
    const last = (a.high - b.low) / speed;
    low = Math.max(low, Math.min(first, last));
    high = Math.min(high, Math.max(first, last));
    const near = (a.low - b.low) / speed;
    const far = (a.high - b.high) / speed;
    fitLow = Math.max(fitLow, Math.min(near, far));
    fitHigh = Math.min(fitHigh, Math.max(near, far));
  }
  const wanted = Math.max(start, Math.min(end, Math.max(fitLow, Math.min(0, fitHigh))));
  // Rounding can leave a contact point just inside the computed interval.
  if (wanted > low && wanted < high && hasArea(clip(move(target, direction, -wanted), edges(window)))) return wanted;
  return (Math.max(start, low) + Math.min(end, high)) / 2;
}

export function projectedFocus(node: HostNode, clips: HostNode[], projected: Projection, reveal: boolean) {
  const windows = [];
  let reachable: ReturnType<typeof edges> = [];
  for (const p of clips.reverse()) {
    const window = clip(corners(p, projected), reachable);
    if (!hasArea(window)) return false;
    const matrix = projected.get(p)?.matrix;
    // One unit of scroll moves content along the matrix column of this viewport's
    // axis. Its painted box already includes any inline layout scale.
    const scale = viewportOf(p) > 0 ? viewportOf(p, (matrix && p.layerBox) ?? p.abs) / viewportOf(p) : 0;
    const [ux, uy] = horizontal(p) ? [matrix?.[0] ?? 1, matrix?.[1] ?? 0] : [matrix?.[2] ?? 0, matrix?.[3] ?? 1];
    const direction = { x: ux * scale, y: uy * scale };
    const scroll = p.props.style?.overflow === 'scroll' && scale > 0;
    const start = scroll ? -p.paintedScrollY : 0;
    const end = scroll ? start + maxScroll(p) : 0;
    reachable = sweep(window, direction, start, end);
    if (reveal) windows.push({ p, window, direction, start, end });
  }
  let target = corners(node, projected);
  if (!hasArea(clip(target, reachable))) return false;
  const updates = [];
  for (const { p, window, direction, start, end } of windows.reverse()) {
    if (start || end) {
      const delta = revealDelta(target, window, direction, start, end);
      target = move(target, direction, -delta);
      updates.push({ p, offset: p.paintedScrollY + delta });
    }
    target = clip(target, edges(window));
    if (!hasArea(target)) return false;
  }
  for (const { p, offset } of updates) if (offset !== p.scrollY) setScrollPosition(p, offset);
  return true;
}
