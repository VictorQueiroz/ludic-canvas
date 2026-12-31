import { setScrollPosition } from '../scroll.ts';
import type { HostNode } from './nodes.ts';
import { horizontal, isScroller, viewportOf } from './scroll-axis.ts';

/** Carry the realized displacement up the tree, including commands made since the last paint. */
export function revealThroughScrollers(node: HostNode, keyboard: number) {
  let { x, y } = node.abs;
  for (let p = node.parent; p; p = p.parent) {
    if (!isScroller(p) || viewportOf(p) <= 0 || viewportOf(p, p.abs) <= 0) continue;
    const scale = viewportOf(p, p.abs) / viewportOf(p);
    const current = p.scrollDriver ? Math.max(0, p.scrollDriver.getOffset()) : p.scrollY;
    if (horizontal(p)) {
      x -= (current - p.paintedScrollY) * scale;
      const left = Math.max(p.abs.x, p.clip?.x ?? -Infinity);
      const right = Math.max(left + node.abs.w, Math.min(p.abs.x + p.abs.w, p.clip ? p.clip.x + p.clip.w : Infinity));
      const delta = x < left ? x - left : Math.max(0, x + node.abs.w - right);
      if (!delta) continue;
      setScrollPosition(p, current + delta / scale);
      x -= (p.scrollY - current) * scale;
      continue;
    }
    y -= (current - p.paintedScrollY) * scale;
    const top = Math.max(p.abs.y, p.clip?.y ?? -Infinity);
    const bottom = Math.max(
      top + node.abs.h,
      Math.min(p.abs.y + p.abs.h, p.clip ? p.clip.y + p.clip.h : Infinity, keyboard - 8),
    );
    const delta = y < top ? y - top : Math.max(0, y + node.abs.h - bottom);
    if (!delta) continue;
    setScrollPosition(p, current + delta / scale);
    y -= (p.scrollY - current) * scale;
  }
}
