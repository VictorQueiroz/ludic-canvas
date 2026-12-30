import { setScrollPosition } from '../scroll.ts';
import type { HostNode } from './nodes.ts';

/** Carry the realized displacement up the tree, including commands made since the last paint. */
export function revealThroughScrollers(node: HostNode, keyboard: number) {
  let y = node.abs.y;
  for (let p = node.parent; p; p = p.parent) {
    if (p.props.style?.overflow !== 'scroll' || p.box.h <= 0 || p.abs.h <= 0) continue;
    const scale = p.abs.h / p.box.h;
    const current = p.scrollDriver ? Math.max(0, p.scrollDriver.getOffset()) : p.scrollY;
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
