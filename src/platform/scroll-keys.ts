import type { HostNode } from '../runtime/nodes.ts';
import { horizontal, isScroller, maxScroll, viewportOf } from '../runtime/scroll-axis.ts';
import { scrollStep, stepTarget } from './scroll-steps.ts';
import type { HostKeyEvent } from './host.ts';

export const keyboardRegion = (node: HostNode) => node.props.keyboardScroll && isScroller(node);

/** Run only after application handlers, and never cross an unowned scroll region or a modal boundary. */
export function scrollByKey(focused: HostNode, modal: HostNode | undefined, e: HostKeyEvent) {
  if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey || (e.shiftKey && e.key !== ' ')) return false;
  if (e.key === ' ' && focused.props.onPress) return false;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') return scrollAlong(focused, modal, e, true) ?? false;
  const vertical = scrollAlong(focused, modal, e, false);
  if (vertical !== undefined) return vertical;
  // Page keys, Space, Home and End belong to a vertical region if there is one.
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') return false;
  return scrollAlong(focused, modal, e, true) ?? false;
}

/** Undefined if there is no region along this axis. */
function scrollAlong(focused: HostNode, modal: HostNode | undefined, e: HostKeyEvent, across: boolean) {
  let found: false | undefined;
  for (let node: HostNode | undefined = focused; node; node = node.parent) {
    if (node.unmounted || node.props.disabled) return false;
    if (isScroller(node) && horizontal(node) === across) {
      if (!keyboardRegion(node)) return false;
      found = false;
      const current = stepTarget(node);
      const page = 0.85 * viewportOf(node);
      let next: number;
      switch (e.key) {
        case 'ArrowDown':
        case 'ArrowRight':
          next = current + 48;
          break;
        case 'ArrowUp':
        case 'ArrowLeft':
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
          next = maxScroll(node);
          break;
        default:
          return false;
      }
      if (scrollStep(node, next, current)) {
        e.preventDefault();
        return true;
      }
    }
    if (node === modal) break;
  }
  return found;
}
