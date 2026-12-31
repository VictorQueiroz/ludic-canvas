import { rowLayoutY } from '../../virtual/row-motion.ts';
import { displace, sampleTween, settledTween } from '../motion/channel.ts';
import { resolveSpec, type SpecContext } from '../motion/transition-spec.ts';
import type { HostNode } from '../nodes.ts';
import type { SurfaceJournal } from './surface.ts';

/** The offset from the new box back to the last presented layout, in the parent's units.
 * Keep the tween separate from style and entry translations so all three can compose. */
export function layoutOffset(
  node: HostNode,
  axis: 'x' | 'y',
  now: number,
  context: SpecContext,
  resized: boolean,
  surface?: SurfaceJournal,
) {
  const key = axis === 'x' ? 'moveX' : 'moveY';
  // Only the exiting owner continues its move. A changed platform curve
  // must not resample a frozen descendant's last accepted displacement.
  if (node.retained && !node.exiting) return node.shownOrigin?.[key];
  const last = axis === 'x' ? node.layoutX : node.layoutY;
  const by = last === undefined ? 0 : last - (axis === 'x' ? node.box.x : rowLayoutY(node));
  const previous = node.tweens.get(key);
  let tween = previous;
  if (!node.retained && by && node.props.move !== undefined) {
    const spec = resized ? undefined : resolveSpec(node.props.move, context, true);
    const current = previous ? { ...previous } : settledTween([0], now);
    const scalar = spec?.type !== 'keyframes' || spec.frames.every(({ value }) => typeof value === 'number');
    tween = spec && scalar ? displace(current, [by], spec, now, context.defaults) : undefined;
  }
  if (tween?.spec && context.scale && (!context.reducedMotion || tween.spec.reducedMotion === 'keep')) {
    // Sampling can settle the tween in place. Measurements, tiles and a
    // failed submit must all leave the last accepted channel intact.
    const sample = sampleTween(tween === previous ? { ...tween } : tween, now, context.defaults);
    if (sample.running) {
      if (tween !== previous) surface?.move(node, key, tween);
      return sample.value[0] ?? 0;
    }
  }
  if (previous) surface?.move(node, key);
}
