import type { LayerAnimationEvent, RenderContext, Rgba } from '../../platform/contracts.ts';
import { sampleOnClock } from '../../motion/sample.ts';
import { defaultMotion } from '../../motion/spec.ts';
import type { HostNode } from '../nodes.ts';
import type { ViewStyle } from '../types.ts';
import type { ShownColors } from '../presence/motion.ts';
import { blendSpec, type StateBlend } from './state-blend.ts';

interface Run {
  node: HostNode;
  property: StateBlend;
  id: number;
  from: number;
  start?: number;
  target: 0 | 1;
  scale: number;
  emitted: boolean;
  colors?: Partial<Record<keyof ShownColors, { off: Rgba; on: Rgba }>>;
}

function eligible(node: HostNode, property: StateBlend) {
  if (node.id > 0xffffff) return false;
  if (property === 'focus') return true;
  const { hoverStyle: h, pressStyle: p, style } = node.props;
  const s = property === 'hover' ? h : p;
  // Numeric style changes also affect geometry and hit testing. A primitive
  // can only carry one blend endpoint; preserve ordered mixing on overlap.
  return (
    !!s &&
    !Object.values(s).some((value) => typeof value === 'number') &&
    !((h?.background && p?.background) || (h?.borderColor && p?.borderColor)) &&
    !(style as ViewStyle | undefined)?.corners &&
    !(style as ViewStyle | undefined)?.edges
  );
}

function sample(run: Run, now: number) {
  return sampleOnClock<number>(
    blendSpec(run.property, run.scale),
    run.from,
    run.target,
    now,
    run.start!,
    undefined,
    defaultMotion,
  ).value;
}

function repaint(node: HostNode) {
  if (!node.destroyed) {
    node.repaint();
    node.ctx.invalidate();
  }
}

/** A submission owns the model endpoints only once the renderer accepts it.
 * Reports may arrive synchronously during end(), including on retarget. */
export class HostedBlends {
  #held = new Map<string, Run>();
  #changes = new Map<string, Run | null>();
  #events?: LayerAnimationEvent[];
  readonly #rollback: (() => void)[] = [];
  #remember(node: HostNode, property: StateBlend) {
    const value = node[`${property}T`];
    const pose = property === 'hover' ? node.phase?.from : undefined;
    const glow = pose?.hoverGlow;
    this.#rollback.push(() => {
      node[`${property}T`] = value;
      if (pose && glow !== undefined) pose.hoverGlow = glow;
      node.tweens.delete('blend:' + property);
      repaint(node);
    });
  }
  #next = 0;
  begin() {
    this.#events = [];
  }
  clear() {
    this.#held.clear();
    this.#rollback.length = 0;
    this.#changes.clear();
    this.#events = undefined;
  }
  finish(success: boolean) {
    if (success) {
      for (const [key, run] of this.#changes) {
        if (run?.emitted && !run.node.destroyed) this.#held.set(key, run);
        else this.#held.delete(key);
      }
    } else for (const restore of this.#rollback) restore();
    this.#rollback.length = 0;
    this.#changes.clear();
    const events = this.#events;
    this.#events = undefined;
    for (const event of events ?? []) this.event(event);
  }
  event(event: LayerAnimationEvent) {
    if (event.phase !== 'completed' && event.phase !== 'interrupted') return;
    if (this.#events) {
      this.#events.push(event);
      return;
    }
    const key = event.layer + ':' + event.property;
    const run = this.#held.get(key);
    if (!run || event.id !== run.id) return;
    this.#held.delete(key);
    // React can remount the same key before the cleanup repaint. Preserve
    // the accepted color even though the host has released its clock.
    if (event.phase === 'completed' && run.colors)
      run.node.shownColors = this.#mix(run, run.target, run.node.shownColors);
    repaint(run.node);
  }
  prepare(node: HostNode, property: StateBlend, current: number, target: 0 | 1, enabled: boolean, scale: number) {
    if (current === target && !this.#held.size) return false;
    const key = node.id + ':' + property;
    const previous = this.#held.get(key);
    if (current === target) {
      if (!previous) return false;
      // A revived view inherits a placement id, not the retired instance's
      // interaction state. Drop its tags even if no final report arrived.
      if (previous.node !== node) {
        this.#changes.set(key, null);
        return false;
      }
    }
    if (!enabled || !eligible(node, property)) {
      if (previous) {
        this.#changes.set(key, null);
        if (previous.node === node) {
          this.#remember(node, property);
          // Resume the same clock when a style becomes painter-owned. The
          // normal local path handles retargeting or snapping on reduction.
          if (enabled)
            node.tweens.set('blend:' + property, {
              from: [previous.from],
              to: [previous.target],
              start: previous.start!,
              spec: blendSpec(property, previous.scale),
            });
        }
      }
      return false;
    }
    if (current !== target) {
      this.#remember(node, property);
      this.#changes.set(key, { node, property, from: current, target, scale, id: ++this.#next, emitted: false });
    } else if (previous) this.#changes.set(key, { ...previous, colors: undefined });
    return true;
  }
  active(node: HostNode, property: StateBlend) {
    if (!this.#changes.size && !this.#held.size) return;
    const key = node.id + ':' + property;
    return this.#changes.has(key) ? this.#changes.get(key) : this.#held.get(key);
  }
  tag(batch: RenderContext, run: Run, off: Rgba, on: Rgba) {
    const { node, property, from, target, scale, id } = run;
    if (!run.emitted) {
      batch.animate!({ layer: node.id, property, from, target, id, spec: blendSpec(property, scale) });
      run.emitted = true;
    }
    batch.blend!({ node: node.id, property, model: target, other: target ? off : on });
    return target ? on : off;
  }
  // Mirror only the endpoints on submission. A retarget inherits the host's
  // sampled value, not the previous model target. No per-frame sampling.
  stage(now: number) {
    for (const [key, run] of this.#changes) {
      if (!run?.emitted || run.start !== undefined) continue;
      const previous = this.#held.get(key);
      if (previous?.node === run.node) run.from = sample(previous, now);
      run.start = now;
    }
  }

  #mix(run: Run, strength: number, initial?: ShownColors) {
    const result = { ...initial };
    for (const key of ['background', 'borderColor', 'color', 'tint'] as const) {
      const pair = run.colors?.[key];
      if (pair) result[key] = pair.off.map((v, i) => v + (pair.on[i]! - v) * strength) as unknown as Rgba;
    }
    return result;
  }

  // A keyed return can precede the first accepted exit paint, including
  // after a rejected submission. Bridge the old presentation, not its model.
  recover(node: HostNode, now: number) {
    const phase = node.phase;
    if (!phase?.recovery) return;
    for (const property of ['hover', 'press'] as const) {
      const run = this.#held.get(node.id + ':' + property);
      if (!run || run.node === node) continue;
      const strength = sample(run, now);
      if (property === 'hover' && run.node.props.hoverStyle?.glow && !run.node.props.style?.glow)
        phase.from = { ...phase.from, hoverGlow: strength };
      if (run.colors) phase.recovery = { ...phase.recovery, colors: this.#mix(run, strength, phase.recovery.colors) };
    }
  }

  freeze(node: HostNode, now: number) {
    if (!this.#held.size) return;
    for (const property of ['hover', 'press', 'focus'] as const) {
      const run = this.active(node, property);
      if (run?.node !== node) continue;
      this.#remember(node, property);
      node[`${property}T`] = sample(run, now);
      // The JS pose stored the model endpoint, not the sample emitted by
      // the host. Freeze the interaction strength before drawing the exit.
      if (property === 'hover' && node.props.hoverStyle?.glow && !node.props.style?.glow) {
        if (node.shown) node.shown.hoverGlow = node.hoverT;
        if (node.phase?.exit) node.phase.from.hoverGlow = node.hoverT;
      }
      this.#changes.set(node.id + ':' + property, null);
    }
  }
}
