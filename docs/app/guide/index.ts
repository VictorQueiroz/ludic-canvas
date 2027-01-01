import type { ComponentType } from 'react';
import { ProjectInit } from './project-init.tsx';
import { Start } from './start.tsx';
import { Architecture } from './architecture.tsx';
import { RuntimeChoice } from './runtime-choice.tsx';
import { MotionStudy } from './motion-study.tsx';
import { Portability } from './portability.tsx';
import { Primitives } from './primitives.tsx';
import { Layout } from './layout.tsx';
import { Assets } from './assets.tsx';
import { FontCli } from './font-cli.tsx';
import { Integration } from './integration.tsx';
import { Motion } from './motion.tsx';
import { Webgpu } from './webgpu.tsx';
import { CompositorWorker } from './compositor-worker.tsx';
import { SharedHost } from './shared-host.tsx';
import { ComponentTimelines } from './component-timelines.tsx';
import { MotionCompositor } from './motion-compositor.tsx';
import { Presence } from './presence.tsx';
import { TextEntry } from './text-entry.tsx';
import { Input } from './input.tsx';
import { Controls } from './controls.tsx';
import { WorldInput } from './world-input.tsx';
import { Virtualization } from './virtualization.tsx';
import { Scrolling } from './scrolling.tsx';
import { Production } from './production.tsx';
import { Troubleshooting } from './troubleshooting.tsx';
import { Build } from './build.tsx';

export interface GuideSection {
  /** Also the section's anchor. */
  id: string;
  title: string;
  Body: ComponentType;
}
export const sections: GuideSection[] = [
  { id: 'project-init', title: 'Generate a game project', Body: ProjectInit },
  { id: 'start', title: 'Your first interface', Body: Start },
  { id: 'architecture', title: 'Architecture', Body: Architecture },
  { id: 'runtime-choice', title: 'Choosing a runtime and recovering a canvas', Body: RuntimeChoice },
  { id: 'motion-study', title: 'Inside the motion study', Body: MotionStudy },
  { id: 'portability', title: 'Experimental native hosts', Body: Portability },
  { id: 'primitives', title: 'Compose primitives', Body: Primitives },
  { id: 'layout', title: 'Layout & styling', Body: Layout },
  { id: 'assets', title: 'Images & fonts', Body: Assets },
  { id: 'font-cli', title: 'Font atlas CLI', Body: FontCli },
  { id: 'integration', title: 'Game-loop integration', Body: Integration },
  { id: 'motion', title: 'Sampling motion', Body: Motion },
  { id: 'webgpu', title: 'WebGPU rendering', Body: Webgpu },
  { id: 'compositor-worker', title: 'Drawing in a worker', Body: CompositorWorker },
  { id: 'shared-host', title: 'Several roots on one context', Body: SharedHost },
  { id: 'component-timelines', title: 'Coordinating component motion', Body: ComponentTimelines },
  { id: 'motion-compositor', title: 'Composing a motion scene', Body: MotionCompositor },
  { id: 'presence', title: 'Entering and leaving', Body: Presence },
  { id: 'text-entry', title: 'Native text entry', Body: TextEntry },
  { id: 'input', title: 'Input & accessibility', Body: Input },
  { id: 'controls', title: 'Controls, modals & controllers', Body: Controls },
  { id: 'world-input', title: 'Wheel & world input', Body: WorldInput },
  { id: 'virtualization', title: 'Large collections & performance', Body: Virtualization },
  { id: 'scrolling', title: 'Browser-native scrolling', Body: Scrolling },
  { id: 'production', title: 'Production support & limits', Body: Production },
  { id: 'troubleshooting', title: 'Troubleshooting', Body: Troubleshooting },
  { id: 'build', title: 'Build, verify & contribute', Body: Build },
];
