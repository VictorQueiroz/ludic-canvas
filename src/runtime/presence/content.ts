import type { HostNode } from '../nodes.ts';
import type { RectBatchProps } from '../types.ts';

// Capture borrowed data at paint, not unmount: another producer can already
// have repopulated the buffers by the time React commits the removal.
const columns = ['x', 'y', 'width', 'height', 'colorIndex'] as const;
export type RectSnapshot = Record<(typeof columns)[number], Float64Array> &
  Pick<RectBatchProps, 'radius' | 'pixelSnap'> & { palette: string[] };

function isRectBatch(props: object): props is RectBatchProps {
  return (
    'x' in props && 'y' in props && 'width' in props && 'height' in props && 'colorIndex' in props && 'palette' in props
  );
}

/** The columns of a rects node. Host props are typed for every tag at once, where `width` is a line's. */
export function rectBatchProps(node: HostNode): RectBatchProps | undefined {
  const props: object = node.props;
  return node.type === 'rects' && isRectBatch(props) ? props : undefined;
}

export function rememberRects(previous: RectSnapshot | undefined, props: RectBatchProps, count: number) {
  // Float64 preserves fractional and large coordinates through local clipping.
  // Reuse the allocation but never retain an oversized producer's tail.
  const copy: RectSnapshot =
    previous?.x.length === count
      ? previous
      : {
          x: new Float64Array(count),
          y: new Float64Array(count),
          width: new Float64Array(count),
          height: new Float64Array(count),
          colorIndex: new Float64Array(count),
          palette: [],
        };
  for (const key of columns) {
    const dst = copy[key],
      src = props[key];
    if (src.length === count) dst.set(src);
    else for (let i = 0; i < count; i++) dst[i] = src[i] ?? 0;
  }
  copy.palette.length = props.palette.length;
  for (let i = 0; i < props.palette.length; i++) copy.palette[i] = props.palette[i] ?? '';
  copy.radius = props.radius;
  copy.pixelSnap = props.pixelSnap;
  return copy;
}

// A layout effect may arm an exit and remove the branch without painting
// between those commits. Freeze remaining borrowed inputs before detaching.
export function detachContent(node: HostNode) {
  if (node.type === 'rects' && !node.shownRects && node.shown) {
    const p = rectBatchProps(node);
    if (!p) return;
    const count = Math.min(
      p.count ?? Infinity,
      p.x?.length,
      p.y?.length,
      p.width?.length,
      p.height?.length,
      p.colorIndex?.length,
    );
    if (Number.isSafeInteger(count) && count >= 0 && p.palette) node.shownRects = rememberRects(undefined, p, count);
  } else if (node.type === 'line' && node.props.from && node.props.to) {
    const points = node.shownLine ?? { from: [...node.props.from], to: [...node.props.to] };
    node.props = { ...node.props, ...points };
  } else if (node.batchRuns?.shown && !node.batchRuns.owned) {
    node.batchRuns.shown = copyRows(node.batchRuns.shown);
  }
}

export function copyRows(content: import('../text-batch.ts').TextBatchContent) {
  return { texts: content.texts.map((row) => ({ ...row })), rects: content.rects.map((rect) => ({ ...rect })) };
}
