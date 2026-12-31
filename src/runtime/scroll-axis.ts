import type { Box, HostNode } from './nodes.ts';

// A region scrolls along one axis. `scrollY`, `paintedScrollY`, `overscrollY` and `contentHeight` are
// measured along it, so everything that moves an offset works the same way for both.

export const horizontal = (node: HostNode) => node.props.scrollAxis === 'horizontal';

export const isScroller = (node: HostNode) => node.props.style?.overflow === 'scroll';

/** The length of a box along the region's axis: its viewport in layout pixels, by default. */
export const viewportOf = (node: HostNode, box: Pick<Box, 'w' | 'h'> = node.box) => (horizontal(node) ? box.w : box.h);

export const maxScroll = (node: HostNode) => Math.max(0, node.contentHeight - viewportOf(node));
