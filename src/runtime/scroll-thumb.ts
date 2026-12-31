import type { HostNode } from './nodes.ts';
import { sampleVector } from '../motion/sample.ts';
import type { MotionDefaults } from '../motion/spec.ts';

export interface ScrollThumb {
  offset: number;
  paintedAt: number;
  sampledAt?: number;
  rested?: number;
  visible: boolean;
}

export function geometry(node: HostNode, box = node.layerBox ?? node.abs) {
  const { h, w } = box;
  const scale = h / node.box.h;
  const extent = node.contentHeight - node.box.h;
  const length = Math.min(h, Math.max(20 * scale, (h * node.box.h) / node.contentHeight));
  const travel = h - length;
  const track = Math.min(w, 14 * scale);
  const width = Math.min(track, 8 * scale);
  return {
    length,
    travel,
    extent,
    top: (travel * node.scrollY) / extent,
    track,
    width,
    inset: Math.min(2 * scale, length / 4),
  };
}

const restDuration = 500;

export function needsThumbPaint(thumb: ScrollThumb | undefined, now: number) {
  return thumb?.visible && thumb.rested !== undefined && now - thumb.rested >= restDuration;
}

export function showThumb(node: HostNode, now: number, defaults: MotionDefaults, scale: number) {
  // Elastic motion displaces content even at a clamped logical offset.
  // Use it for visibility, while geometry stays on the track.
  const offset = node.scrollY + node.overscrollY;
  const state = (node.thumb ??= { offset, paintedAt: now, rested: now, visible: true });
  state.paintedAt = now;
  state.sampledAt = node.ctx.scheduler?.now();
  if (offset !== state.offset) {
    state.offset = offset;
    if (state.rested !== undefined) state.rested = now;
  }
  const idle = state.rested === undefined ? 0 : now - state.rested;
  // Duration scaling changes the fade but not the rest before it.
  const opacity =
    idle < restDuration
      ? 1
      : (sampleVector(
          { type: 'timing', duration: defaults.duration * scale, curve: { cubicBezier: defaults.curve } },
          [1],
          [0],
          idle - restDuration,
        ).value[0] ?? 0);
  state.visible = opacity > 0;
  return opacity;
}

export function holdThumb(node: HostNode | undefined, held: boolean) {
  const thumb = node?.thumb;
  if (!thumb || held === (thumb.rested === undefined)) return;
  // Event timestamps may use system uptime. Measure elapsed scheduler time
  // relative to the last paint and keep the application frame clock origin.
  const sincePaint =
    thumb.sampledAt === undefined ? 0 : (node?.ctx.scheduler?.now() ?? thumb.sampledAt) - thumb.sampledAt;
  thumb.rested = held ? undefined : Math.max(thumb.paintedAt, thumb.paintedAt + sincePaint);
  // A post-paint hit test can acquire a fading track without a new input event.
  node?.ctx.invalidate();
}
