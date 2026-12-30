import { relativeBounds, type LayerTransform, type projectLayers } from './layer-geometry.ts';
import type { HostNode } from '../runtime/nodes.ts';
import { setScrollPosition } from '../scroll.ts';

/** Project a control through nested clips. A scrollable ancestor can reveal
 * an otherwise clipped child, but cannot change horizontal visibility. */
export function focusPath(node: HostNode, reveal = false, projected?: ReturnType<typeof projectLayers>): boolean {
  if (!(projected?.get(node) ?? node).clip) return true;
  // Resolve clipping and scroll offsets in the nearest viewport's axes. A
  // quarter turn changes the screen axis of scrolling, not the local one.
  let viewport: LayerTransform | undefined;
  for (let p = node.parent; p; p = p.parent)
    if (p.props.style?.overflow === 'scroll') {
      viewport = projected?.get(p)?.matrix;
      break;
    }
  const bounds = (n: HostNode) => {
    const shown = projected?.get(n);
    if (!viewport) return shown?.abs ?? n.abs;
    return relativeBounds(viewport, shown?.matrix, shown ? n.layerBox! : n.abs);
  };
  const clips = [];
  let { x: left, y: top, w, h } = bounds(node);
  let right = left + w,
    bottom = top + h;
  for (let p = node.parent; p; p = p.parent) {
    const overflow = p.props.style?.overflow;
    if (overflow !== 'scroll' && overflow !== 'hidden') continue;
    const box = bounds(p);
    left = Math.max(left, box.x);
    right = Math.min(right, box.x + box.w);
    if (left >= right) return false;
    clips.push({ p, box });
  }

  // From outside in, find the band each viewport can show through every
  // enclosing mask. Expand that band by its travel in either direction so an
  // inner viewport can use all (but only) the outer scrollers' reachable area.
  const windows = [];
  let start = -Infinity,
    end = Infinity;
  for (const {
    p,
    box: { y, h },
  } of clips.reverse()) {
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
