import type { LayerAnimation } from './contracts.ts';
import type { AnimatedValueCommand } from '../runtime/motion/values.ts';
import type { TimelineCommand } from '../motion/timeline.ts';

// Descriptions, including keyframe values, are plain data. The portable host
// may not provide structuredClone, and JSON would lose non-finite numbers.
function snapshot(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snapshot);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item)]));
}

export function copyTimelineCommand(command: TimelineCommand): TimelineCommand {
  return command.type === 'create' ? (snapshot(command) as TimelineCommand) : { ...command };
}

export function copyValueCommand(command: AnimatedValueCommand): AnimatedValueCommand {
  return command.op === 'derive' || command.op === 'animate'
    ? (snapshot(command) as AnimatedValueCommand)
    : { ...command };
}

export function copyLayerAnimation(change: LayerAnimation): LayerAnimation {
  return snapshot(change) as LayerAnimation;
}
