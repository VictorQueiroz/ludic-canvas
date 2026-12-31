import type { LayoutBackend } from '../../platform/contracts.ts';
import type { CommitBridge } from './commits.ts';

// Private capability on an owned layout backend. No process-wide active
// root and no bridge dependency for ordinary portable hosts.
export const commitMirror = Symbol('commitMirror');
export type MirroredLayout = LayoutBackend & { [commitMirror]?: CommitBridge };
