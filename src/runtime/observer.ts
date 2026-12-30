import type { ProfilerOnRenderCallback } from 'react';
import type { ScrollHandle } from '../scroll.ts';
import type { FrameProfile } from './profile.ts';

/** A scroll region mounted in the frame's layout, in tree order. Offsets are in logical units. */
export interface FrameRegion {
  /** The host node's id: unique among the roots of one runtime, and kept until the region unmounts. */
  readonly id: number;
  /** What the application attached; it identifies the region across a new label or a remount. */
  readonly handle: ScrollHandle | undefined;
  readonly label: string | undefined;
  readonly offset: number;
}

/** React's work since the previous observed frame, whether it ran inside a frame or between two. */
export interface ReactWork {
  /** Time rendering, summed over `commits`. Effects, layout and paint are not included. */
  readonly ms: number;
  readonly commits: number;
  /** Every Profiler callback's arguments in order. Regions nest: a region's time includes its children's. */
  readonly renders: readonly Parameters<ProfilerOnRenderCallback>[];
}

/**
 * One painted frame of one root. Times are milliseconds on the host scheduler's clock.
 * `totalMs` contains every other time here but `react.ms`; `paintMs` contains `painterMs` and
 * `batchEndMs`; `inputMs` contains `afterPaintMs`. None of them covers what the host does with the
 * batch later, on the GPU or another thread.
 */
export interface FrameMetrics extends FrameProfile {
  /** Counts this root's observed frames from 1. */
  readonly update: number;
  readonly regions: readonly FrameRegion[];
  /** Walking the host tree and recording its commands. */
  readonly painterMs: number;
  /** The renderer's `end()`, which hands the batch to the host, and ending the paint pass. */
  readonly batchEndMs: number;
  /** Refreshing hover and focus against the painted geometry. */
  readonly afterPaintMs: number;
  /** Absent when `react` was not asked for, or React was built without profiling. */
  readonly react?: ReactWork;
}

/**
 * Receives one root's frames. A frame that draws nothing, is skipped or throws reports nothing, and
 * nothing is reported after the root is destroyed. Without an observer or profiling the runtime reads no clock
 * and collects nothing.
 */
export interface FrameObserver {
  /** Also measure React, which wraps the tree in a Profiler. Read once, when the root is created. */
  readonly react?: boolean;
  /** Runs at the end of the frame. The metrics belong to the observer; a throw goes to `onError`. */
  frame(metrics: FrameMetrics): void;
}
