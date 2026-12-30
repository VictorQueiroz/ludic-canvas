import type { PaintFrame } from '../paint.ts';
import type { HostNode } from '../nodes.ts';
import { animationScale } from './transition-spec.ts';

/** The absolute root clock keeps newly visible decorations in phase with existing ones. */
export function loopTime(now: number, scale: number): number | undefined {
  const time = now / scale;
  return scale > 0 && Number.isFinite(time) ? time : undefined;
}

export function breatheFactor(amplitude: number, phase: number, time: number) {
  return 1 - amplitude * (0.5 + 0.5 * Math.sin((time / 1000) * 1.3 + phase));
}

/** Only shader batches use begin's time exclusively for effects. Keep recording
 * and timeline timestamps on the presentation clock, even at zero scale. */
export function drawTime({ batch, time, now, motion }: PaintFrame) {
  if (!batch.shaderClock || !motion) return time;
  return (loopTime(now, animationScale(motion)) ?? 0) / 1000;
}

/** A legacy renderer adds 2.2 * time to the phase at draw time. Compensate
 * for its unscaled clock without growing the float32 phase indefinitely. */
export function pulsePhase(node: number, frame: PaintFrame, time: number, scale: number) {
  if (scale === 1 || frame.batch.shaderClock) return node;
  return (node + (((time / 1000 - frame.time) * 2.2) % (2 * Math.PI))) % (2 * Math.PI);
}

export function movingDecoration(node: HostNode, frame?: PaintFrame) {
  if (frame?.reducedMotion || frame?.motion?.animationScale === 0) return false;
  const { style, hoverStyle, dash, speed } = node.props;
  const glow = style?.glow ?? (node.hoverT > 0.01 ? hoverStyle?.glow : undefined);
  return !!style?.breathe || !!glow?.pulse || (node.type === 'line' && (dash ?? 0) > 0 && !!speed);
}
