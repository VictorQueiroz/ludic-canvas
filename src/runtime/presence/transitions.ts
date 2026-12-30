// Transitions: the `enter` and `exit` parts a node animates through when it appears and when React
// removes it. Each helper returns both parts, to spread on a node:
// <View {...fade()} />, <View {...combine(fade(), slide('bottom'))} />.
import type { Enter, Exit } from '../types.ts';

/** A node's enter and exit parts, as the `enter` and `exit` props take them. */
export interface Presence {
  enter?: Enter;
  exit?: Exit;
}

/** How a part moves: its duration or spec (`animation`), delay and Reduce Motion rule. */
export type PresenceTiming = Pick<Enter, 'duration' | 'animation' | 'delay' | 'reducedMotion'>;

/** The same part in and out: the node enters from it and exits to it. */
export function symmetric(part: Enter): Presence {
  return { enter: part, exit: part };
}

/** Different parts in and out, for appearance and removal. */
export function asymmetric(parts: Presence): Presence {
  return { ...parts };
}

/** Fades the node in from transparent and out to transparent. */
export function fade(timing: PresenceTiming = {}): Presence {
  return symmetric({ opacity: 0, ...timing });
}

/**
 * Moves the node in from an edge and out toward it, by its own laid-out size or by `distance`
 * logical units.
 */
export function slide(
  edge: NonNullable<Enter['edge']>,
  options: PresenceTiming & { distance?: number } = {},
): Presence {
  const { distance, ...timing } = options;
  if (distance === undefined) return symmetric({ edge, ...timing });
  const sign = edge === 'top' || edge === 'left' ? -1 : 1;
  const offset =
    edge === 'top' || edge === 'bottom' ? { translateY: sign * distance } : { translateX: sign * distance };
  return symmetric({ ...offset, ...timing });
}

/** Scales the node in from `from` and out to it, about its center. */
export function scale(from: number, timing: PresenceTiming = {}): Presence {
  return symmetric({ scale: from, ...timing });
}

/** Merges transitions part by part; a later one wins where they set the same field. */
export function combine(...presences: readonly Presence[]): Presence {
  const result: Presence = {};
  for (const presence of presences) {
    if (presence.enter) result.enter = { ...result.enter, ...presence.enter };
    if (presence.exit) result.exit = { ...result.exit, ...presence.exit };
  }
  return result;
}
