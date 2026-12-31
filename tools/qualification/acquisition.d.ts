// The harness that desktop.mjs injects into its copied consumer, and the record it keeps.
import type { Protocol } from 'playwright-core/types/protocol';
import type { verifyArtifact } from '../release/verify.mjs';

/** One drained buffer. Columns are listed in `configuration.frameColumns`. */
export interface AcquiredFrames {
  frames: number[][];
  droppedFrames: number;
  visibility: { at: number; state: string }[];
}

interface Acquisition {
  mount(): Promise<void>;
  destroy(): void;
  frame(now: number, cpu: number, calls: number, textureBytes: number): void;
  drain(): AcquiredFrames;
}

declare global {
  interface Window {
    __ludicQualification: Acquisition;
  }
}

export interface Checkpoint extends AcquiredFrames {
  phase: string;
  at: string;
  elapsedMs: number;
  heap: Protocol.Runtime.getHeapUsageReturnValue;
  dom: Protocol.Memory.getDOMCountersReturnValue;
  processes: { type: string; cpuTimeSeconds: number; rssKiB: number | null }[];
  mirrors: number;
  diskFreeBytes: number;
  viewport: { width: number; height: number } | null;
}

export interface DesktopReport {
  schema: number;
  startedAt: string;
  finishedAt?: string;
  status: 'incomplete' | 'partial' | 'smoke-only' | 'failed';
  requestedSeconds: number;
  acquiredDurationMs?: number;
  source: { commit: string; dirty: boolean; sdkDiffFromRelease: string | null };
  acquisitionScriptSha256: string;
  host: { platform: string; osRelease: string; osVersion?: string; cpu: string | undefined; memoryBytes: number };
  configuration: { viewport: { width: number; height: number } } & Record<string, unknown>;
  coverage: Record<string, string>;
  instrumentation: string;
  artifact?: ReturnType<typeof verifyArtifact>;
  consumerSource?: { mainSha256: string; lockSha256: string };
  instrumentedSource?: { mainSha256: string; entrySha256: string };
  server?: { mode: string; host: string };
  browser?: {
    name: string;
    version: string;
    isolatedProfile: boolean;
    softwareGpuRequested: boolean;
    graphics?: { renderer: unknown; vendor: unknown };
  };
  checkpoints: Checkpoint[];
  errors: { at: string; message: string }[];
  remaining?: string[];
  error?: string | undefined;
}
