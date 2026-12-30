import type { Exit, ViewStyle } from '../runtime/types.ts';
import type { HostNode } from '../runtime/nodes.ts';

// React removes rows before the list's layout effect commits the new key index.
// Check membership at paint, when we can distinguish eviction from removal.
const membership = new WeakMap<Exit, () => boolean>();

export function rowExit(exit: Exit, stillPresent: () => boolean) {
  const part = { ...exit };
  membership.set(part, stillPresent);
  return part;
}

export function evictedRow(exit: Exit | undefined) {
  return exit && membership.get(exit)?.();
}

// The internal spacer, not an accessibility role or a borrowed controller,
// distinguishes these item positions from arbitrary options in scroll areas.
const spacers = new WeakSet<ViewStyle>();
export function rowSpacer(height: number): ViewStyle {
  const style: ViewStyle = { height, width: '100%', flexShrink: 0 };
  spacers.add(style);
  return style;
}

export function rowLayoutY(node: HostNode) {
  const spacer = node.parent;
  const shift = spacer?.parent?.anchorShift;
  return shift && spacer?.props.style && spacers.has(spacer.props.style) ? node.box.y - shift : node.box.y;
}
