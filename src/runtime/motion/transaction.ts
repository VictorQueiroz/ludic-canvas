import type { AnyProps } from '../types.ts';
import type { HostNode } from '../nodes.ts';
import { transitionFor, type Transition } from './transition-spec.ts';

let active: Transition | undefined;

export function inTransaction<T>(transition: Transition, body: () => T): T {
  const outer = active;
  active = transition;
  try {
    return body();
  } finally {
    active = outer;
  }
}

const channels = [
  'translateX',
  'translateY',
  'opacity',
  'scale',
  'scaleX',
  'scaleY',
  'rotate',
  'anchorX',
  'anchorY',
  'background',
  'borderColor',
  'borderRadius',
  'tint',
  'color',
  'mix',
  'fill',
] as const;

const indicators = ['progressBar', 'progressRing'] as const;

// React can commit more than once before paint. Preserve a pending spec only
// while the target that received it is still current, even in a hidden subtree.
export function stageTransaction(node: HostNode, prev: AnyProps, next: AnyProps) {
  if (active === undefined && !node.transactions) return;
  for (const key of channels) {
    const changed = key === 'mix' || key === 'fill' ? prev[key] !== next[key] : prev.style?.[key] !== next.style?.[key];
    if (!changed) continue;
    const spec = transitionFor(active, key);
    if (spec === undefined) node.transactions?.delete(key);
    else (node.transactions ??= new Map()).set(key, spec);
  }
  // The bar and ring share a transition key, but can receive separate
  // transactions between two frames. An indeterminate value drops its channel.
  for (const key of indicators) {
    if (prev[key]?.value === next[key]?.value) continue;
    const spec = next[key]?.value === undefined ? undefined : transitionFor(active, 'progress');
    if (spec === undefined) node.transactions?.delete(key);
    else (node.transactions ??= new Map()).set(key, spec);
  }
}
