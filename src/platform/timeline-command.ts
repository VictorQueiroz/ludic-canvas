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
