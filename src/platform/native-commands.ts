import type { AnimatedValueBinding, AnimatedValueCommand } from '../runtime/motion/values.ts';
import type { TimelineCommand } from '../motion/timeline.ts';
import { CommandRenderer } from './commands.ts';

export interface DrawBridge {
  drawVersion?: number;
  surfaceVersion?: number;
  motionVersion?: number;
  timelineVersion?: number;
  animatedValues?(surface: number, commands: AnimatedValueCommand[]): void;
  submit(
    surface: number,
    commands: Float32Array,
    resources: number[],
    width: number,
    height: number,
    time: number,
    version?: 2,
    animations?: null,
    bindings?: readonly AnimatedValueBinding[] | null,
    timelines?: readonly TimelineCommand[],
  ): void;
}

/** Old bindings take exactly six arguments. Never infer layer support from the bridge ABI. */
export function nativeCommands(bridge: DrawBridge, surface: number) {
  const version = bridge.drawVersion === 2 ? 2 : 1;
  const motion = version === 2 && bridge.motionVersion === 1;
  return new CommandRenderer(
    (frame) => {
      const resources = frame.resources.map((resource) => Number(resource.handle));
      if (frame.version === 2 && frame.timelines?.length)
        bridge.submit(
          surface,
          frame.commands,
          resources,
          frame.width,
          frame.height,
          frame.time,
          2,
          null,
          frame.bindings ?? null,
          frame.timelines,
        );
      else if (frame.version === 2 && frame.bindings?.length)
        bridge.submit(
          surface,
          frame.commands,
          resources,
          frame.width,
          frame.height,
          frame.time,
          2,
          null,
          frame.bindings,
        );
      else if (frame.version === 2)
        bridge.submit(surface, frame.commands, resources, frame.width, frame.height, frame.time, 2);
      else bridge.submit(surface, frame.commands, resources, frame.width, frame.height, frame.time);
    },
    {
      surfaceTreatments: version === 2 && bridge.surfaceVersion === 1,
      version,
      timelines: motion && bridge.timelineVersion === 1,
      ...(motion && typeof bridge.animatedValues === 'function'
        ? { values: (commands) => bridge.animatedValues!(surface, commands) }
        : {}),
    },
  );
}
