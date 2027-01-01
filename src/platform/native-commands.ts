import type { LayerAnimation } from './contracts.ts';
import type { AnimatedValueBinding, AnimatedValueCommand } from '../runtime/motion/values.ts';
import type { TimelineCommand } from '../motion/timeline.ts';
import { CommandRenderer } from './commands.ts';

export interface DrawBridge {
  textVersion?: number;
  drawVersion?: number;
  surfaceVersion?: number;
  motionVersion?: number;
  blendVersion?: number;
  effectsVersion?: number;
  timelineVersion?: number;
  arcVersion?: number;
  animatedValues?(surface: number, commands: AnimatedValueCommand[]): void;
  submit(
    surface: number,
    commands: Float32Array,
    resources: number[],
    width: number,
    height: number,
    time: number,
    version?: 2,
    animations?: readonly LayerAnimation[] | null,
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
      const args = [surface, frame.commands, resources, frame.width, frame.height, frame.time] as const;
      if (frame.version === 1) bridge.submit(...args);
      else if (frame.timelines?.length)
        bridge.submit(...args, 2, frame.animations ?? null, frame.bindings ?? null, frame.timelines);
      else if (frame.bindings?.length) bridge.submit(...args, 2, frame.animations ?? null, frame.bindings);
      else if (frame.animations?.length) bridge.submit(...args, 2, frame.animations);
      else bridge.submit(...args, 2);
    },
    {
      surfaceTreatments: version === 2 && bridge.surfaceVersion === 1,
      version,
      motion,
      blends: motion && bridge.blendVersion === 1,
      decorations: motion && bridge.effectsVersion === 1,
      timelines: motion && bridge.timelineVersion === 1,
      textSpans: bridge.textVersion === 2,
      arcs: version === 2 && bridge.arcVersion === 1,
      ...(motion && typeof bridge.animatedValues === 'function'
        ? { values: (commands) => bridge.animatedValues?.(surface, commands) }
        : {}),
    },
  );
}
