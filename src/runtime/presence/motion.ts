import { activeDuration, sampleOnClock } from '../../motion/sample.ts';
import { resolveSpec, type SpecContext } from '../motion/transition-spec.ts';
import type { Origin } from './origin.ts';
import type { HostNode } from '../nodes.ts';
import type { Enter } from '../types.ts';
import type { Color } from '../../motion/spec.ts';
import { parseColor } from '../../platform/color.ts';
import { retarget, settledTween } from '../motion/channel.ts';

export const transformChannels = [
  'opacity',
  'translateX',
  'translateY',
  'scale',
  'scaleX',
  'scaleY',
  'rotate',
  'anchorX',
  'anchorY',
] as const;
const channels = [...transformChannels, 'hoverGlow'] as const;
export type Pose = Record<(typeof channels)[number], number>;
// Presence declarations keep their public shorthand; a revived presentation
// can additionally bridge interrupted interaction transforms and their pivots.
type Resume = Enter & Partial<Pose>;
const colors = ['background', 'borderColor', 'color', 'tint'] as const;
export type ShownColors = Partial<Record<(typeof colors)[number], Color>>;
export interface Phase {
  exit: boolean;
  recovery?: { owner: Enter; colors?: ShownColors };
  resume?: Resume;
  from: Pose;
  start?: number;
  /** An exiting owner continues its layout move while its model tweens pause. */
  moveAt?: number;
  origin?: Origin;
}

function extent(node: HostNode, axis: 0 | 1) {
  const dimension = axis === 0 ? 'w' : 'h';
  const { from, to, relative, width } = node.props;
  if (node.type !== 'line' || !from || !to) return node.box[dimension];
  // An absolute line has no Yoga size. Slide by its painted span, including caps.
  const unit = relative && node.parent ? (node.phase?.origin?.line ?? node.parent.box)[dimension] : 1;
  return Math.abs(to[axis] - from[axis]) * unit + (width ?? 1.5);
}

function value(part: Resume, key: keyof Pose, node: HostNode) {
  if (part[key] !== undefined) return part[key];
  if (key === 'translateX')
    return part.edge === 'left' ? -extent(node, 0) : part.edge === 'right' ? extent(node, 0) : undefined;
  if (key === 'translateY')
    return part.edge === 'top' ? -extent(node, 1) : part.edge === 'bottom' ? extent(node, 1) : undefined;
  return undefined;
}

function recover(node: HostNode, phase: Phase, pose: Pose, now: number, context: SpecContext, textColor: string) {
  if (!phase.recovery) return;
  const { owner, colors: shown } = phase.recovery;
  phase.recovery = undefined;
  const { duration, animation, reducedMotion } = owner;
  const resume: Resume = { duration, animation, reducedMotion };
  // Compare once against the replacement's first model sample. A suspended
  // tween resumes at the same value and must not be interpolated a second time.
  // Shifting a fractional clock origin can change low bits below the
  // precision of the submitted float32 pose.
  for (const key of channels)
    if (Math.fround(pose[key]) !== Math.fround(phase.from[key])) resume[key] = phase.from[key];
  phase.resume = resume;

  // Interaction and timeline overrides are no longer owned. Return only
  // their affected colors to the replacement model, before inherited opacity.
  if (!shown) return;
  const spec = resolveSpec(animation ?? duration ?? 420, context);
  const timing = spec && { ...spec, delay: 0, reducedMotion };
  for (const key of colors) {
    const from = shown[key];
    if (!from) continue;
    const target = node.props.style?.[key] ?? (key === 'color' ? textColor : key === 'tint' ? '#ffffff' : undefined);
    if (Array.isArray(target)) continue;
    const tween = retarget(settledTween([...from], now), parseColor(target), timing, now, context.defaults);
    tween.settleOnTarget = true;
    node.tweens.set(key, tween);
  }
}

export function present(
  node: HostNode,
  pose: Pose,
  now: number,
  context: SpecContext,
  store: boolean,
  textColor: string,
  controlled?: Set<string>,
  liveTarget?: (key: (typeof channels)[number]) => number | undefined,
) {
  const phase = node.phase;
  const start = phase ? (phase.start ?? now) : node.mountedAt;
  if (phase && store) phase.start = start;
  if (phase?.recovery) recover(node, phase, pose, now, context, textColor);
  let running = false;
  for (const key of channels) {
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
    const target = phase?.exit ? edge : (liveTarget?.(key) ?? pose[key]);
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
    if (!sample.settled) controlled?.add(key);
    running ||= !sample.settled;
    pose[key] = sample.settled ? target : sample.value;
  }
  if (store) {
    node.inMotion = running;
    if (phase && !phase.exit && !running) node.phase = undefined;
  }
  return running;
}
