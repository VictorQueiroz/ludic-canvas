import type { HostNode } from '../runtime/nodes.ts';
import { setScrollPosition } from '../scroll.ts';
import type { HostKeyEvent } from './host.ts';

export const keyboardRegion = (node: HostNode) => node.props.keyboardScroll && node.props.style?.overflow === 'scroll';

/** Run only after application handlers, and never cross an unowned scroll region or a modal boundary. */
export function scrollByKey(focused: HostNode, modal: HostNode | undefined, e: HostKeyEvent) {
  if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey || (e.shiftKey && e.key !== ' ')) return false;
  if (e.key === ' ' && focused.props.onPress) return false;
  for (let node: HostNode | undefined = focused; node; node = node.parent) {
    if (node.unmounted || node.props.disabled) return false;
    if (node.props.style?.overflow === 'scroll') {
      if (!keyboardRegion(node)) return false;
      const height = node.box.h;
      const max = Math.max(0, node.contentHeight - height);
      // Native scrolling can advance between frames. Don't jump back to the last painted offset.
      const current = Math.max(0, Math.min(max, node.scrollDriver?.getOffset() ?? node.scrollY));
      const page = 0.85 * height;
      let next: number;
      switch (e.key) {
        case 'ArrowDown':
          next = current + 48;
          break;
        case 'ArrowUp':
          next = current - 48;
          break;
        case 'PageDown':
          next = current + page;
          break;
        case 'PageUp':
          next = current - page;
          break;
        case ' ':
          next = current + (e.shiftKey ? -page : page);
          break;
        case 'Home':
          next = 0;
          break;
        case 'End':
          next = max;
          break;
        default:
          return false;
      }
      if (height > 0 && Math.min(max, Math.max(0, next)) !== current) {
        setScrollPosition(node, next);
        e.preventDefault();
        return true;
      }
    }
    if (node === modal) break;
  }
  return false;
}
