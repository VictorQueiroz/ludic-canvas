import type { LayerAnimation, RenderContext, LayerProperties } from '../../platform/contracts.ts';
import type { HostNode, Box } from '../nodes.ts';
import type { AnimationSpec, Curve, Keyframe, Transform } from '../../motion/spec.ts';

/** The curve of half a cosine wave, 0.5 − 0.5·cos(π·p), within 0.002 (CSS's easeInOutSine). */
const halfWave: Curve = { cubicBezier: [0.37, 0, 0.63, 1] };

/** One period of a cosine wave from `from` to `peak` at its middle and back. */
function wave(from: number, peak: number): Keyframe<number>[] {
  return [
    { offset: 0, value: from, curve: halfWave },
    { offset: 0.5, value: peak, curve: halfWave },
    { offset: 1, value: from },
  ];
}

const modulo = (value: number, period: number) => ((value % period) + period) % period;

/**
 * A spec repeated forever, `position` loop milliseconds into its `period` when it starts: a
 * negative delay, as a CSS animation's, puts it there. The host's animation scale slows it.
 */
function loop<S extends AnimationSpec>(spec: S, period: number, position: number, scale: number): S {
  return { ...spec, duration: period * scale, repeat: 'forever', delay: -modulo(position, period) * scale };
}

/** Breathing's period: the painter's sin(1.3·t) with t in seconds. */
const breathePeriod = (2000 * Math.PI) / 1.3;
export function breatheSpec(amplitude: number, phase: number, loopTime: number, scale: number): AnimationSpec {
  const angle = (loopTime / 1000) * 1.3 + phase + Math.PI / 2;
  const position = (modulo(angle, Math.PI * 2) / (Math.PI * 2)) * breathePeriod;
  return loop({ type: 'keyframes', duration: 0, frames: wave(1, 1 - amplitude) }, breathePeriod, position, scale);
}

// The Ludic Canvas batch shader uses sin(2.2 t + node) and mod(x − speed · t, dash).
// Explicit endpoints keep a changed speed or period from inheriting a previous loop's offset.
function phaseSpec(to: number, period: number, position: number, scale: number): AnimationSpec {
  return loop(
    {
      type: 'keyframes',
      duration: 0,
      frames: [
        { offset: 0, value: 0 },
        { offset: 1, value: to },
      ],
    },
    period,
    position,
    scale,
  );
}

export function glowSpec(node: number, loopTime: number, scale: number): AnimationSpec {
  const turn = 2 * Math.PI;
  return phaseSpec(turn, (turn * 1000) / 2.2, loopTime + (node * 1000) / 2.2, scale);
}

export function dashSpec(dash: number, speed: number, loopTime: number, scale: number): AnimationSpec {
  return phaseSpec(Math.sign(speed) * dash, (dash * 1000) / Math.abs(speed), loopTime, scale);
}

/** The indeterminate ring turns once every 0.9 s: its arc layer's rotation runs from 0 to 2π. */
export const ringPeriod = 900;
export function ringSpec(loopTime: number, scale: number): AnimationSpec {
  return phaseSpec(Math.PI * 2, ringPeriod, loopTime, scale);
}

export const identity: Transform = { translateX: 0, translateY: 0, scaleX: 1, scaleY: 1, rotation: 0 };

/**
 * The infinite progress bit: 2% of the track wide (`bit` device pixels), it moves across in
 * 4 s and is three times as wide halfway. Its layer starts at the track's left edge and scales
 * about the bit's center; both move linearly between the start, the middle and the end.
 */
export const barPeriod = 4000;
export function barSpec(bit: number, loopTime: number, scale: number): AnimationSpec {
  const at = (translateX: number, scaleX: number): Transform => ({ ...identity, translateX, scaleX });
  return loop(
    {
      type: 'keyframes',
      duration: 0,
      frames: [
        { offset: 0, value: at(0, 1) },
        { offset: 0.5, value: at(25 * bit, 3) },
        { offset: 1, value: at(49 * bit, 1) },
      ],
    },
    barPeriod,
    loopTime,
    scale,
  );
}

/** Under Reduce Motion the whole track pulses its opacity, 0.5 − 0.25·cos(2π·t / 2 s). */
export const barPulsePeriod = 2000;
export function barPulseSpec(loopTime: number, scale: number): AnimationSpec {
  return loop({ type: 'keyframes', duration: 0, frames: wave(0.25, 0.75) }, barPulsePeriod, loopTime, scale);
}

export const effectBase: LayerProperties = {
  ...identity,
  x: 0,
  y: 0,
  w: 0,
  h: 0,
  anchorX: 0.5,
  anchorY: 0.5,
  opacity: 1,
  cornerRadius: 0,
  clip: false,
};

// A long-lived root can exhaust the protocol's exact float32 id range.
// Keep painting on the ordinary clock rather than submitting an invalid layer.
export function canLoop(batch: RenderContext, node: HostNode, nativeScrolling?: ReadonlySet<HostNode>) {
  if (!batch.beginLoop || !batch.closeLayer || !batch.patch || (node.ctx.nextNodeId ?? 0) >= 0xffffff) return false;
  if (!node.props.style?.breathe) return true;
  // A retained opacity clock cannot remove or restore hit regions between submissions.
  // Keep breathing on the painter if any inherited alpha could cross its visibility cutoff.
  let remaining = 64;
  function minimum(current: HostNode) {
    const { style, hoverStyle, pressStyle, disabled, enter, transition } = current.props;
    const channel = current.tweens.get('opacity');
    if (
      enter ||
      transition ||
      (current.phase && !current.retained) ||
      current.transactions?.has('opacity') ||
      channel?.spec ||
      current.ctx.timelines?.values(current)?.opacity !== undefined ||
      current.ctx.timelines?.holds(current)
    )
      return 0;
    const opacity = style?.opacity ?? 1;
    if (typeof opacity !== 'number') return 0;
    return (
      Math.min(1, opacity, channel?.from[0] ?? 1, hoverStyle?.opacity ?? 1, pressStyle?.opacity ?? 1) *
      (disabled ? 0.45 : 1) *
      (1 - Math.max(0, style?.breathe ?? 0))
    );
  }
  function visible(current: HostNode, parent: number): boolean {
    // External content reads paintedOpacity, not the retained layer's clock.
    if (current.props.editor || nativeScrolling?.has(current)) return false;
    const alpha = parent * minimum(current);
    if (!(alpha > 0.003)) return false;
    for (const child of current.children) {
      if (--remaining < 0 || ('props' in child && !visible(child, alpha))) return false;
    }
    return true;
  }
  let inherited = 1;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (--remaining < 0) return false;
    inherited *= minimum(parent);
  }
  return visible(node, inherited);
}

/** Each effect gets its own channel, separate from the node's animated style.
 * Keep the id stable across reflows and allocate only on negotiated surfaces. */
export function effectLayer(node: HostNode, name: string) {
  const ids = (node.loopLayers ??= new Map<string, number>());
  let id = ids.get(name);
  if (id === undefined) {
    id = node.ctx.nextNodeId = (node.ctx.nextNodeId ?? 0) + 1;
    ids.set(name, id);
  }
  return id;
}

export function openEffect(
  batch: RenderContext,
  node: HostNode,
  name: 'breathe' | 'glow' | 'dash' | 'arc' | 'sweep' | 'pulse',
  signature: string,
  create: () => Omit<LayerAnimation, 'layer'>,
  box?: Box,
) {
  const id = effectLayer(node, name);
  batch.beginLoop?.(id, box ? { ...effectBase, ...box } : effectBase, signature, () => ({ layer: id, ...create() }));
}
