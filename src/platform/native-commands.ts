import { CommandRenderer } from './commands.ts';

export interface DrawBridge {
  drawVersion?: number;
  submit(
    surface: number,
    commands: Float32Array,
    resources: number[],
    width: number,
    height: number,
    time: number,
    version?: 2,
  ): void;
}

/** Old bindings take exactly six arguments. Never infer layer support from the bridge ABI. */
export function nativeCommands(bridge: DrawBridge, surface: number) {
  const version = bridge.drawVersion === 2 ? 2 : 1;
  return new CommandRenderer(
    (frame) => {
      const resources = frame.resources.map((resource) => Number(resource.handle));
      if (frame.version === 2)
        bridge.submit(surface, frame.commands, resources, frame.width, frame.height, frame.time, 2);
      else bridge.submit(surface, frame.commands, resources, frame.width, frame.height, frame.time);
    },
    { version },
  );
}
