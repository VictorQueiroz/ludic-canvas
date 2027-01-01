import { present } from '../present.ts';
import type { ScrollPath } from '../runtime/motion/hosted-scrolls.ts';
import type { HostNode } from '../runtime/nodes.ts';
import { maxScroll, viewportOf } from '../runtime/scroll-axis.ts';
import { scrollRouteVisible } from './scroll-visibility.ts';
import { interruptGlide, setScrollPosition } from '../scroll.ts';

type Running = { target: number; time: number };
// A reservation replaces the input destination, not the clock driving the
// visible offset. Even deeply nested steps share just one running sample.
export type ScrollSeek = Running | { target: number; running: Running | undefined };

const running = (seek: ScrollSeek | undefined) => seek && ('running' in seek ? seek.running : seek);
const approach = 55;
const clamp = (n: HostNode, offset: number) => Math.max(0, Math.min(offset, maxScroll(n)));

// Native scrolling may advance between frames. Never substitute a canvas target for its live offset.
export const stepTarget = (node: HostNode) =>
  clamp(
    node,
    node.scrollDriver?.getOffset() ?? node.scrollSeek?.target ?? node.ctx.hostedScrolls?.shown(node) ?? node.scrollY,
  );

function visible(node: HostNode) {
  if (node.ctx.hostPlacesLayers && node.hitLayer !== undefined && node.ctx.scrollPlaced?.(node) === false) return false;
  return !node.scrollDriver && viewportOf(node) > 0 && scrollRouteVisible(node, false);
}

export function advanceSeek(node: HostNode, now: number) {
  const seek = node.scrollSeek;
  if (!seek) return;
  // Host placement can synchronously replace or interrupt this destination.
  const active = visible(node);
  if (node.scrollSeek !== seek) return;
  if (active) sample(node, running(seek), now);
  else node.scrollSeek = undefined;
}

/** Sample before publishing, or before replacing a target between frames. */
function sample(node: HostNode, seek: Running | undefined, now: number) {
  if (!seek) return;
  seek.target = clamp(node, seek.target);
  const elapsed = Math.max(0, now - seek.time);
  seek.time += elapsed;
  // Exponential approach: after 55 ms the remaining distance has fallen by 1/e.
  const remaining = (seek.target - node.scrollY) * Math.exp(-elapsed / approach);
  if (node.ctx.motionPreferences?.reducedMotion || Math.abs(remaining) < 0.5) {
    // A frame inside the clock callback may settle the old motion before
    // the new destination has a start time. Keep that reservation alive.
    if (node.scrollSeek === seek) setScrollPosition(node, seek.target);
    else node.scrollY = seek.target;
  } else node.scrollY = seek.target - remaining;
}

/** The rest of a region's way to its destination. */
export function seekPath(node: HostNode): ScrollPath | undefined {
  const seek = running(node.scrollSeek);
  if (!seek) return;
  const target = clamp(node, seek.target);
  const distance = target - node.scrollY;
  const duration = approach * Math.log(2 * Math.abs(distance));
  const left = (t: number) => (t < duration ? distance * Math.exp(-t / approach) : 0);
  return { duration, step: approach / 4, at: (t) => target - left(t), slope: (t) => left(t) / approach };
}

/** Keep an inner viewport stationary under the gesture. Do not reset its
 * own accumulating destination or cross a modal boundary. */
export function interruptAncestorSeeks(node: HostNode) {
  for (let current = node; current.parent && !current.props.modal; current = current.parent) {
    if (!current.parent.scrollSeek) continue;
    current.parent.ctx.hostedScrolls?.catchUp(current.parent);
    current.parent.scrollSeek = undefined;
  }
}

/** Keyboard and discrete wheel input share a clamped destination. */
export function scrollStep(node: HostNode, offset: number, current: number) {
  if (node.unmounted || !Number.isFinite(offset) || viewportOf(node) <= 0) return false;
  if (node.props.smoothScrollSteps && !node.scrollDriver && !scrollRouteVisible(node, false)) return false;
  const target = clamp(node, offset);
  // Do not scroll the page behind a region that is still approaching its limit.
  if (current === target && (!node.scrollSeek || node.scrollDriver || node.scrollY === target)) return false;
  interruptAncestorSeeks(node);
  if (current === target) return true;
  if (!node.props.smoothScrollSteps || node.scrollDriver) {
    setScrollPosition(node, target);
    return true;
  }
  // The clock is supplied by the host. Nested keys must accumulate against
  // this destination, while focus, teardown and direct input may revoke it.
  interruptGlide(node);
  const previous = node.scrollSeek;
  const motion = running(previous);
  const request = (node.scrollSeek = { target, running: motion });
  let now: number;
  let active: boolean;
  try {
    now = node.ctx.motionPreferences?.reducedMotion ? 0 : present(node.ctx.scheduler, 'root scheduler').now();
    if (!Number.isFinite(now)) throw new Error('Invalid scroll step timestamp');
    active = node.scrollSeek === request && visible(node);
  } catch (error) {
    if (node.scrollSeek === request) node.scrollSeek = previous;
    throw error;
  }
  if (node.scrollSeek !== request) return true;
  if (!active) {
    node.scrollSeek = undefined;
    return false;
  }
  // A nested frame can have advanced further than the clock just returned.
  if (motion) now = Math.max(motion.time, now);
  sample(node, motion, now);
  const immediate = node.ctx.motionPreferences?.reducedMotion || Math.abs(node.scrollY - target) <= 0.5;
  setScrollPosition(node, immediate ? target : node.scrollY);
  if (!immediate) node.scrollSeek = { target, time: now };
  node.ctx.invalidate();
  return true;
}
