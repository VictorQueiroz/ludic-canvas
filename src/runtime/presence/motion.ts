import { activeDuration, sampleOnClock } from '../../motion/sample.ts';
import { resolveSpec, type SpecContext } from '../motion/transition-spec.ts';
import type { HostNode } from '../nodes.ts';
import type { Enter } from '../types.ts';

export interface Pose {
  opacity: number;
  translateX: number;
  translateY: number;
  scale: number;
}
export interface Phase {
  exit: boolean;
  resume?: Enter;
  from: Pose;
  start?: number;
  origin?: { x: number; y: number };
}

function extent(node: HostNode, axis: 0 | 1) {
  const dimension = axis === 0 ? 'w' : 'h';
  const { from, to, relative, width } = node.props;
  if (node.type !== 'line' || !from || !to) return node.box[dimension];
  // An absolute line has no Yoga size. Slide by its painted span, including caps.
  const unit = relative && node.parent ? node.parent.box[dimension] : 1;
  return Math.abs(to[axis] - from[axis]) * unit + (width ?? 1.5);
}

function value(part: Enter, key: keyof Pose, node: HostNode) {
  if (part[key] !== undefined) return part[key];
  if (key === 'translateX')
    return part.edge === 'left' ? -extent(node, 0) : part.edge === 'right' ? extent(node, 0) : undefined;
  if (key === 'translateY')
    return part.edge === 'top' ? -extent(node, 1) : part.edge === 'bottom' ? extent(node, 1) : undefined;
  return undefined;
}

export function present(node: HostNode, pose: Pose, now: number, context: SpecContext, store: boolean) {
  const phase = node.phase;
  const start = phase ? (phase.start ?? now) : node.mountedAt;
  if (phase && store) phase.start = start;
  let running = false;
  for (const key of ['opacity', 'translateX', 'translateY', 'scale'] as const) {
    // An exit starts with the painted pose, not the unmounted model. Only
    // channels that actually run below may replace it (including crossfades).
    if (phase?.exit) pose[key] = phase.from[key];
    let part = phase?.exit ? node.props.exit : node.props.enter;
    if (phase && !phase.exit && (!part || value(part, key, node) === undefined)) part = node.props.exit;
    if (phase?.resume && !phase.exit && (!part || value(part, key, node) === undefined)) part = phase.resume;
    if (!part || !context.scale) continue;
    let edge = value(part, key, node);
    let timing = part.animation ?? part.duration ?? 420;
    // Legacy enter-only props still skip animation by default.
    const rule = part.reducedMotion ?? (node.props.exit || part.animation || part.edge ? 'crossfade' : 'instant');
    if (context.reducedMotion && rule !== 'keep') {
      if (rule === 'instant' || key !== 'opacity') continue;
      if (part.edge || part.translateX !== undefined || part.translateY !== undefined || part.scale !== undefined) {
        // A fallback may change how a finite exit looks, not turn a
        // disabled, paused or endless exit into a new retained animation.
        if (phase?.exit) {
          const source = resolveSpec(timing, context);
          if (
            !source ||
            source.type === 'keyframes' ||
            !Number.isFinite(activeDuration(source, [0], [1], undefined, { defaults: context.defaults }))
          )
            continue;
        }
        timing = 'platform';
        edge ??= 0;
      }
    }
    if (edge === undefined) continue;
    const target = phase?.exit ? edge : pose[key];
    const from = phase?.from[key] ?? edge;
    const spec = resolveSpec(timing, context);
    if (!spec || spec.type === 'keyframes' || from === target || start === -Infinity) {
      pose[key] = target;
      continue;
    }
    const delay =
      phase && !phase.exit
        ? 0
        : part.delay === undefined
          ? (part.animation?.delay ?? 0) * context.scale
          : part.delay * context.scale;
    const timed = { ...spec, delay };
    // A paused or infinitely repeating exit could otherwise retain its subtree forever.
    if (
      phase?.exit &&
      !Number.isFinite(activeDuration(timed, [from], [target], undefined, { defaults: context.defaults }))
    )
      continue;
    const sample = sampleOnClock<number>(timed, from, target, now, start, undefined, context.defaults);
    running ||= !sample.settled;
    pose[key] = sample.settled ? target : sample.value;
  }
  if (store) {
    node.inMotion = running;
    if (phase && !phase.exit && !running) node.phase = undefined;
  }
  return running;
}
