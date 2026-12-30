import type { Color } from '../motion/spec.ts';
import type { LayerAnimations } from './layer-animations.ts';
import { patchCodes } from './commands.ts';
import { DRAW_COMMAND_STRIDE as stride, DrawOp, patchCode } from './draw-ops.ts';
import type { ContentPatch } from './contracts.ts';

type Patch = { layer: number; at: number; kind: ContentPatch };
const tags = new Map(Object.entries(patchCodes).map(([kind, code]) => [Number(code), kind as ContentPatch]));

const compatible: Record<ContentPatch, readonly number[]> = {
  radius: [DrawOp.Rect, DrawOp.Gradient, DrawOp.Image, DrawOp.Ring],
  background: [DrawOp.Rect],
  borderColor: [DrawOp.Ring],
  focusRing: [DrawOp.Ring],
  fill: [DrawOp.Rect],
  progressBar: [DrawOp.Rect],
  progressRing: [DrawOp.Line],
  glowPulse: [DrawOp.Glow],
  dashOffset: [DrawOp.Line],
  tint: [DrawOp.Image],
  mix: [DrawOp.Image],
  color: [DrawOp.Glyph, DrawOp.Line],
};

/** Resolve tags only on accepted model submissions, never by walking the tree at refresh. */
export function contentIndex(commands: Float32Array) {
  const stack: number[] = [];
  const layers = new Set<number>();
  const offsets: number[] = [];
  const patches: Patch[] = [];
  for (let at = 0; at < commands.length; at += stride) {
    const op = commands[at]!;
    const tag = patchCode(commands, at);
    if (tag) {
      const kind = tags.get(tag);
      const layer = stack.at(-1);
      if (!layer || !kind || !compatible[kind].includes(op)) throw new Error('Invalid layer content patch');
      patches.push({ layer, at, kind });
    }
    if (op === DrawOp.LayerOpen) {
      const layer = commands[at + 1]!;
      stack.push(layer);
      layers.add(layer);
      offsets.push(at);
    } else if (op === DrawOp.LayerClose) stack.pop();
  }
  return { layers, offsets, patches };
}

const clamp = (value: number) => Math.max(0, Math.min(1, value));
export function applyPatches(
  commands: Float32Array,
  patches: readonly Patch[],
  animations: LayerAnimations,
  presented: (layer: number, property: 'cornerRadius') => number | undefined,
  now: number,
) {
  for (const { layer, at, kind } of patches) {
    const op = commands[at]!;
    const model = commands[at + 23]!;
    const radius = presented(layer, 'cornerRadius');
    if (radius !== undefined) {
      if (op === DrawOp.Rect || op === DrawOp.Ring) commands[at + 9] = radius + (kind === 'focusRing' ? model : 0);
      if (op === DrawOp.Gradient) commands[at + 13] = radius;
      if (op === DrawOp.Image) commands[at + 14] = radius;
    }
    if (kind === 'fill' || kind === 'progressBar' || kind === 'progressRing') {
      const fraction = clamp(Number(animations.presented(layer, kind) ?? model));
      if (kind !== 'progressRing') commands[at + 3] = commands[at + 3]! * fraction;
      else {
        const cx = commands[at + 1]!,
          cy = commands[at + 2]!,
          r = commands[at + 3]!,
          step = commands[at + 4]!;
        const count = Math.max(2, Math.ceil(fraction * 40));
        const arc = (2 * Math.PI * fraction) / count;
        for (let n = 0; n < 2; n++) {
          const angle = arc * (step + n) - Math.PI / 2;
          commands[at + 1 + 2 * n] = cx + Math.cos(angle) * r;
          commands[at + 2 + 2 * n] = cy + Math.sin(angle) * r;
        }
        if (!fraction || step >= count) commands.fill(0, at + 5, at + 9);
      }
    } else if (kind === 'glowPulse') {
      const angle = Number(animations.presented(layer, kind) ?? 0);
      const pulse = 1 + model * Math.sin(angle);
      for (let i = 5; i <= 8; i++) commands[at + i] = commands[at + i]! * pulse;
    } else if (kind === 'dashOffset') {
      // Line records encode speed, not displacement. Preserve the ordinary
      // shader contract at the presentation time, including reverse motion.
      commands[at + 11] = now === 0 ? 0 : (Number(animations.presented(layer, kind) ?? 0) * 1000) / now;
    } else if (kind !== 'focusRing' && kind !== 'radius') {
      const color = animations.presented(layer, kind === 'mix' ? 'tint' : kind) as Color | undefined;
      if (color) commands.set(color, at + 5);
      if (kind === 'mix') {
        const mix = clamp(Number(animations.presented(layer, 'mix') ?? model));
        for (let i = 5; i <= 8; i++) commands[at + i] = commands[at + i]! * mix;
      }
    }
  }
}
