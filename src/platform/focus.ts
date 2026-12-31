import { projectedFocus } from './focus-projection.ts';
import type { projectLayers } from './layer-geometry.ts';
import type { HostNode } from '../runtime/nodes.ts';
import { setScrollPosition } from '../scroll.ts';
import { horizontal, isScroller } from '../runtime/scroll-axis.ts';

export function focusPath(node: HostNode, reveal = false, projected?: ReturnType<typeof projectLayers>): boolean {
  if (!(projected?.get(node) ?? node).clip) return true;
  const clips: HostNode[] = [];
  for (let p = node.parent; p; p = p.parent) {
    const overflow = p.props.style?.overflow;
    if (overflow === 'scroll' || overflow === 'hidden') clips.push(p);
  }
  // A transformed or horizontal scroller can move a target across either surface axis.
  // Keep the interval fast path for ordinary, vertically scrolling controls.
  const tilted = (n: HostNode) => {
    const matrix = projected?.get(n)?.matrix;
    return matrix && (matrix[1] !== 0 || matrix[2] !== 0 || matrix[3] < 0);
  };
  if ((projected && (tilted(node) || clips.some(tilted))) || clips.some((p) => isScroller(p) && horizontal(p)))
    return projectedFocus(node, clips, projected ?? new Map<HostNode, never>(), reveal);
  let { x: left, y: top, w, h } = projected?.get(node)?.abs ?? node.abs;
  let right = left + w,
    bottom = top + h;

  // From outside in, find the band each viewport can show through every
  // enclosing mask. Expand that band by its travel in either direction so an
  // inner viewport can use all (but only) the outer scrollers' reachable area.
  const windows = [];
  let start = -Infinity,
    end = Infinity;
  for (const p of clips.reverse()) {
    const { x, y, w, h } = projected?.get(p)?.abs ?? p.abs;
    left = Math.max(left, x);
    right = Math.min(right, x + w);
    if (left >= right) return false;
    start = Math.max(start, y);
    end = Math.min(end, y + h);
    if (start >= end) return false;
    const scroll = p.props.style?.overflow === 'scroll' && p.box.h > 0;
    const scale = scroll ? h / p.box.h : 0;
    const max = Math.max(0, p.contentHeight - p.box.h);
    if (reveal) windows.push({ p, start, end, scale, max });
    start -= p.paintedScrollY * scale;
    end += (max - p.paintedScrollY) * scale;
  }
  if (top >= end || bottom <= start) return false;

  // Work back out, moving each scroller only as far as necessary.
  for (const { p, start, end, scale, max } of windows.reverse()) {
    if (scale) {
      const dy = top < start ? top - start : Math.max(0, bottom - end);
      const offset = Math.min(max, Math.max(0, p.paintedScrollY + dy / scale));
      const shift = (p.paintedScrollY - offset) * scale;
      top += shift;
      bottom += shift;
      if (offset !== p.scrollY) setScrollPosition(p, offset);
    }
    top = Math.max(top, start);
    bottom = Math.min(bottom, end);
  }
  return true;
}

export function scopeOf(n: HostNode, id: string) {
  for (let p = n.parent; p; p = p.parent) if (p.props.id === id) return p;
}
