import type { HostNode } from '../runtime/nodes.ts';
import { interruptGlide, setScrollPosition } from '../scroll.ts';

const clamp = (n: HostNode, offset: number) => Math.max(0, Math.min(offset, n.contentHeight - n.box.h));

// Native scrolling may advance between frames. Never substitute a canvas target for its live offset.
export const stepTarget = (node: HostNode) =>
  clamp(node, node.scrollDriver?.getOffset() ?? node.scrollSeek?.target ?? node.scrollY);

/** Sample before publishing, or before replacing a target between frames. */
export function advanceSeek(node: HostNode, now: number) {
  const seek = node.scrollSeek;
  if (seek?.time === undefined) return;
  if (node.unmounted || node.scrollDriver || node.box.h <= 0 || node.hidden) {
    node.scrollSeek = undefined;
    return;
  }
  seek.target = clamp(node, seek.target);
  const elapsed = Math.max(0, now - seek.time);
  seek.time += elapsed;
  // Exponential approach: after 55 ms the remaining distance has fallen by 1/e.
  const remaining = (seek.target - node.scrollY) * Math.exp(-elapsed / 55);
  if (node.ctx.motionPreferences?.reducedMotion || Math.abs(remaining) < 0.5) {
    setScrollPosition(node, seek.target);
  } else node.scrollY = seek.target - remaining;
}

/** Keyboard and discrete wheel input share a clamped destination. */
export function scrollStep(node: HostNode, offset: number, current: number) {
  if (node.unmounted || !Number.isFinite(offset) || node.box.h <= 0) return false;
  const target = clamp(node, offset);
  // Do not scroll the page behind a region that is still approaching its limit.
  if (current === target) return !!node.scrollSeek && !node.scrollDriver && node.scrollY !== target;
  if (!node.props.smoothScrollSteps || node.scrollDriver || node.ctx.motionPreferences?.reducedMotion) {
    setScrollPosition(node, target);
    return true;
  }
  // The clock is supplied by the host. Nested keys must accumulate against
  // this destination, while focus, teardown and direct input may revoke it.
  interruptGlide(node);
  const previous = node.scrollSeek;
  const request = (node.scrollSeek = { target });
  let now: number;
  try {
    now = Math.max(previous?.time ?? -Infinity, node.ctx.scheduler!.now());
  } catch (error) {
    if (node.scrollSeek === request) node.scrollSeek = previous;
    throw error;
  }
  if (node.scrollSeek !== request) return true;
  node.scrollSeek = previous;
  advanceSeek(node, now);
  const immediate = node.ctx.motionPreferences?.reducedMotion || Math.abs(node.scrollY - target) <= 0.5;
  setScrollPosition(node, immediate ? target : node.scrollY);
  if (!immediate) node.scrollSeek = { target, time: now };
  node.ctx.invalidate();
  return true;
}
