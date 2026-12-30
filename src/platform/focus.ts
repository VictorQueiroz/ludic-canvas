import type { HostNode } from '../runtime/nodes.ts';
import { setScrollPosition } from '../scroll.ts';

/** Project a control through nested clips. A scrollable ancestor can reveal
 * an otherwise clipped child, but cannot change horizontal visibility. */
export function focusPath(node: HostNode, reveal = false): boolean {
  if (!node.clip) return true;
  let { x: left, y: top, w, h } = node.abs;
  let right = left + w,
    bottom = top + h;
  for (let p = node.parent; p; p = p.parent) {
    const overflow = p.props.style?.overflow;
    if (overflow !== 'scroll' && overflow !== 'hidden') continue;
    const { x, y, w, h } = p.abs;
    left = Math.max(left, x);
    right = Math.min(right, x + w);
    if (left >= right) return false;
    if (overflow === 'scroll' && p.box.h > 0 && h > 0) {
      const scale = h / p.box.h;
      // A fixed mask around this viewport narrows its usable region. Stop at
      // the next scroll region: it gets its own opportunity to reveal the row.
      let start = y,
        end = y + h;
      for (let ancestor = p.parent; ancestor; ancestor = ancestor.parent) {
        const clip = ancestor.props.style?.overflow;
        if (clip === 'scroll') break;
        if (clip === 'hidden') {
          start = Math.max(start, ancestor.abs.y);
          end = Math.min(end, ancestor.abs.y + ancestor.abs.h);
        }
      }
      if (start >= end) return false;
      const dy = top < start ? top - start : Math.max(0, bottom - end);
      const offset = Math.min(Math.max(0, p.contentHeight - p.box.h), Math.max(0, p.paintedScrollY + dy / scale));
      const shift = (p.paintedScrollY - offset) * scale;
      top += shift;
      bottom += shift;
      if (reveal && offset !== p.scrollY) setScrollPosition(p, offset);
    }
    top = Math.max(top, y);
    bottom = Math.min(bottom, y + h);
    if (top >= bottom) return false;
  }
  return true;
}

export function scopeOf(n: HostNode, id: string) {
  for (let p = n.parent; p; p = p.parent) if (p.props.id === id) return p;
}
