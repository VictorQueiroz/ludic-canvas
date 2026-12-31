import type { HostNode } from '../runtime/nodes.ts';
import { horizontal } from '../runtime/scroll-axis.ts';
import type { Painter } from '../runtime/paint.ts';
import type { ScrollPresentation } from '../runtime/presentation.ts';

function overlaps(a: HostNode, b: HostNode) {
  return (
    a.abs.x < b.abs.x + b.abs.w &&
    b.abs.x < a.abs.x + a.abs.w &&
    a.abs.y < b.abs.y + b.abs.h &&
    b.abs.y < a.abs.y + a.abs.h
  );
}

function descends(node: HostNode, ancestor: HostNode) {
  for (let parent = node.parent; parent; parent = parent.parent) if (parent === ancestor) return true;
  return false;
}

/** AppKit owns scrolling and scrollbar chrome. The portable painter still draws the contents. */
export class NativeScrollPresentation implements ScrollPresentation {
  readonly active = new Set<HostNode>();
  readonly info = {
    regions: 0,
    tiles: 0,
    rasterBytes: 0,
    copiedTiles: 0,
    copyCallMs: 0,
    drawCalls: 0,
    submittedQuads: 0,
  };
  private attached = new Set<HostNode>();
  private painter?: Painter;
  private geometry: number[] = [];
  private offsets = new Map<HostNode, number>();
  private enabled = true;

  private readonly sync: (geometry: number[]) => void;
  private readonly read: (id: number) => number | undefined;
  private readonly write: (id: number, position: number, contentHeight: number) => void;
  constructor(
    sync: NativeScrollPresentation['sync'],
    read: NativeScrollPresentation['read'],
    write: NativeScrollPresentation['write'],
  ) {
    this.sync = sync;
    this.read = read;
    this.write = write;
  }

  prepare(_root: HostNode, _nodes: readonly HostNode[], painter: Painter) {
    this.painter = painter;
    return false;
  }

  capture() {}

  afterPaint() {
    if (!this.enabled || !this.painter) return;
    const candidates = this.painter.hitList;
    const modal = this.painter.visible.findLast((n) => Boolean(n.props.modal));
    const geometry: number[] = [];
    const next = new Set<HostNode>();
    for (const [index, node] of candidates.entries()) {
      if (
        (modal && node !== modal && !descends(node, modal)) ||
        node.props.style?.overflow !== 'scroll' ||
        horizontal(node) ||
        node.props.scrollMode === 'canvas' ||
        node.props.scrollContent ||
        node.props.disabled ||
        (node.props.onWheel && !node.props.wheelSideways)
      )
        continue;
      const { x, y, w, h } = node.abs;
      const clip = node.clip;
      if (
        w <= 0 ||
        h <= 0 ||
        Math.abs(w - node.box.w) > 0.01 ||
        Math.abs(h - node.box.h) > 0.01 ||
        (clip &&
          (x < clip.x - 0.01 || y < clip.y - 0.01 || x + w > clip.x + clip.w + 0.01 || y + h > clip.y + clip.h + 0.01))
      )
        continue;
      let ancestorClaimsWheel = false;
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (parent.props.style?.overflow === 'scroll' || parent.props.onWheel) {
          ancestorClaimsWheel = true;
          break;
        }
      }
      if (
        ancestorClaimsWheel ||
        candidates.some((other, z) => {
          if (other === node || !overlaps(node, other)) return false;
          if (descends(other, node)) return Boolean(other.props.onWheel || other.props.style?.overflow === 'scroll');
          // Every unrelated foreground hit surface wins wheel routing at the overlap.
          return z > index;
        })
      )
        continue;
      // The view and its offset belong to a mount, not a revivable paint layer.
      if (!this.attached.has(node)) {
        let raw = node.scrollY;
        // The extent from this frame's layout: AppKit learns it with an offset set before the
        // geometry is published after paint, or it would clamp to the previous frame's extent.
        let extent = node.contentHeight;
        let limit = Math.max(0, extent - node.box.h);
        // The host may reattach the same node. Never route a queued write
        // from its previous mount into the new region.
        const driver: NonNullable<HostNode['scrollDriver']> = {
          region: node.semanticKey,
          setExtent: (contentHeight, viewportHeight) => {
            if (node.scrollDriver !== driver) return;
            extent = contentHeight;
            const previous = limit;
            limit = Math.max(0, extent - viewportHeight);
            // Only a range reduction can turn a valid host offset into stale overscroll.
            if (limit < previous && (this.read(node.semanticKey) ?? node.scrollY) > limit) {
              this.write(node.semanticKey, limit, extent);
            }
          },
          getOffset: () => (raw = this.read(node.semanticKey) ?? node.scrollY),
          setOffset: (offset) => {
            if (node.scrollDriver !== driver) return;
            raw = offset;
            this.write(node.semanticKey, offset, extent);
          },
          elasticOffset: (logicalOffset) => raw - logicalOffset,
        };
        node.scrollDriver = driver;
      }
      next.add(node);
      // Compare against what was actually painted, not a newer host offset.
      this.offsets.set(node, node.paintedScrollY);
      geometry.push(node.semanticKey, x, y, w, h, node.contentHeight, node.scrollY, node.props.wheelSideways ? 1 : 0);
    }
    for (const node of this.attached)
      if (!next.has(node)) {
        node.scrollDriver = undefined;
        this.offsets.delete(node);
      }
    this.attached = next;
    // Offset is used only when an AppKit view attaches. Avoid resending static
    // rectangles on every scroll tick.
    if (
      geometry.length !== this.geometry.length ||
      geometry.some((value, index) => index % 8 !== 6 && value !== this.geometry[index])
    ) {
      this.sync(geometry);
      this.geometry = geometry;
    }
    this.info.regions = next.size;
  }

  moved() {
    for (const [node, offset] of this.offsets)
      if ((this.read(node.semanticKey) ?? node.scrollY) !== offset) return true;
    return false;
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (!enabled) this.clear();
  }

  destroy() {
    this.clear();
  }

  private clear() {
    for (const node of this.attached) node.scrollDriver = undefined;
    this.attached.clear();
    this.offsets.clear();
    if (this.geometry.length) this.sync([]);
    this.geometry = [];
    this.info.regions = 0;
  }
}
