import type { HostNode } from '../runtime/nodes.ts';

const factor = (value?: number | { readonly value: number }) =>
  typeof value === 'number' ? value : (value?.value ?? 1);

export function scrollRouteVisible(node: HostNode, pointer: boolean) {
  // Input and scroll sampling run before paint, so the previous hit list can still include
  // descendants of a hidden Activity or a container which just stopped input.
  let opacity = 1;
  for (let n: HostNode | undefined = node; n; n = n.parent) {
    const style = n.props.style;
    if (n.unmounted || n.hidden || (pointer && n.props.pointerEvents === 'none') || style?.display === 'none')
      return false;
    // The host may still be presenting a fully visible timeline over a
    // transparent model. Local timelines likewise override the base style.
    if (n.ctx.timelines?.holds(n)) continue;
    const presented = n.ctx.timelines?.values(n);
    const alpha = presented?.opacity ?? style?.opacity;
    const zoom = presented?.scale ?? style?.scale;
    opacity *= factor(alpha) * (n.props.disabled ? 0.45 : 1);
    if (
      n.paintedOpacity <= 0.003 ||
      n.paintedScale <= 0 ||
      opacity <= 0.003 ||
      factor(zoom) <= 0 ||
      factor(style?.scaleX) <= 0 ||
      factor(style?.scaleY) <= 0
    )
      return false;
  }
  return true;
}
