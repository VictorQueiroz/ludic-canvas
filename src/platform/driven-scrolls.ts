import { HostedScrolls, type ScrollRun } from '../runtime/motion/hosted-scrolls.ts';
import type { HostNode } from '../runtime/nodes.ts';
import { maxScroll, viewportOf } from '../runtime/scroll-axis.ts';

/** Content up to this length is painted whole. */
const whole = 6000;

/**
 * Gives every region with a native driver a layer of its own, so the compositor can scroll it while the
 * application is busy. What it can reach must be painted beforehand: all of short content, and two screens in
 * each direction of long content.
 */
export class DrivenScrolls extends HostedScrolls {
  readonly #driven = new Map<HostNode, ScrollRun>();
  readonly #layers = new WeakMap<HostNode, number>();

  override prepare(node: HostNode, now: number) {
    if (!node.scrollDriver) {
      this.#forget(node);
      super.prepare(node, now);
      return;
    }
    // Ends motion that began before the region had its driver.
    if (super.get(node)) super.prepare(node, now);
    const limit = maxScroll(node);
    const viewport = viewportOf(node);
    const range = { start: 0, end: limit + viewport };
    if (limit > whole && viewport > 0) {
      const page = Math.floor(node.scrollY / viewport);
      range.start = Math.max(0, (page - 2) * viewport);
      range.end = Math.min(limit, (page + 3) * viewport) + viewport;
    }
    let run = this.#driven.get(node);
    if (!run) {
      let content = this.#layers.get(node);
      if (content === undefined) {
        content = (node.ctx.nextNodeId ?? 0) + 1;
        node.ctx.nextNodeId = content;
        this.#layers.set(node, content);
      }
      const path = { duration: 0, step: 1, at: () => node.scrollY, slope: () => 0 };
      run = { path, start: now, end: node.scrollY, range, limit, across: false, content, thumb: 0, rests: true };
      this.#driven.set(node, run);
    }
    run.limit = limit;
    if (run.range.start !== range.start || run.range.end !== range.end) run.range = range;
    node.scrollRenderRange = run.range;
  }
  override get(node: HostNode) {
    return this.#driven.get(node) ?? super.get(node);
  }
  override begin(nodes: readonly HostNode[]) {
    super.begin(nodes);
    for (const node of this.#driven.keys()) if (node.unmounted || !nodes.includes(node)) this.#forget(node);
  }
  /** The regions that have been painted, with what the compositor needs to know of each. */
  *painted(): Generator<{ node: HostNode; layer: number; scale: number; limit: number }> {
    for (const [node, { content, placed, limit }] of this.#driven)
      if (placed) yield { node, layer: content, scale: placed.content, limit };
  }

  #forget(node: HostNode) {
    const run = this.#driven.get(node);
    if (!run) return;
    if (node.scrollRenderRange === run.range) node.scrollRenderRange = undefined;
    this.#driven.delete(node);
  }
}
