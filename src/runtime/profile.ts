/** Opt-in wall-clock measurements inside the runtime. Excludes root setup and asynchronous GPU execution. */
export interface FrameProfile {
  layoutMs: number;
  readLayoutMs: number;
  /** Scroll-store synchronization and synchronous virtual-window React commits. */
  scrollCommitMs: number;
  paintMs: number;
  inputMs: number;
  totalMs: number;
  mountedNodes: number;
  /** Layout calculations performed this frame. Zero when reusing the last boxes. */
  layoutPasses: number;
  /** Nodes actually visited by the painter, excluding replayed subtrees. */
  walkedNodes: number;
  /** Nodes in paint order, including replayed subtrees. */
  paintedNodes: number;
  submittedQuads: number;
}
