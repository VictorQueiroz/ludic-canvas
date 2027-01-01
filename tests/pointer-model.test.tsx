import { readFile } from 'node:fs/promises';
import { useLayoutEffect, type ReactNode } from 'react';
import { expect, test } from 'vitest';
import {
  createHeadlessHost,
  createPortableUI,
  DRAW_COMMAND_STRIDE,
  DrawOp,
  FontBook,
  RecordingRenderer,
  View,
  type PresentedTransforms,
  type UIPointerEvent,
  type UIWheelEvent,
} from '../src/core.ts';
import { presentedLayers } from '../src/runtime/engine/presented.ts';
import { layerFields } from '../src/platform/draw-ops.ts';
import { RangeReader, RangeWriter } from '../src/runtime/engine/ranges.ts';
import { YogaLayout } from '../src/wasm/layout.ts';
import { nth } from './support/narrow.ts';
import {
  clearance,
  paths,
  PointerModel,
  toSurface,
  type Box,
  type Entry,
  type Pose,
  type Sample,
} from './support/pointer-model.ts';

const width = 240,
  height = 180;
const rest: Pose = { x: 0, y: 0, scaleX: 1, scaleY: 1, turn: 0, anchorX: 0.5, anchorY: 0.5 };
const wasm = readFile(new URL('../assets/layout.wasm', import.meta.url));

function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const between = (from: number, to: number) => from + next() * (to - from);
  return {
    between,
    whole: (from: number, to: number) => Math.round(between(from, to)),
    chance: (odds: number) => next() < odds,
  };
}
type Random = ReturnType<typeof random>;

const pose = ({ between }: Random): Pose => ({
  x: between(-20, 20),
  y: between(-20, 20),
  scaleX: between(0.6, 1.6),
  scaleY: between(0.6, 1.6),
  turn: between(-Math.PI, Math.PI),
  anchorX: between(0, 1),
  anchorY: between(0, 1),
});
function box(pick: Random, id: string, depth: number): Box {
  const { whole, chance } = pick;
  const layer = chance(0.6);
  const children = depth < 3 ? Array.from({ length: whole(1, 3) }, (_, i) => box(pick, `${id}.${i}`, depth + 1)) : [];
  const disabled = !children.length && chance(0.15);
  return {
    id,
    tag: 0,
    left: whole(-20, 90),
    top: whole(-20, 60),
    width: whole(30, 120),
    height: whole(30, 120),
    layer,
    pose: layer ? pose(pick) : rest,
    clip: chance(0.4),
    on: chance(0.6) ? 'pointer' : chance(0.3) ? 'hover' : disabled || chance(0.5) ? 'wheel' : 'nothing',
    block: chance(0.1),
    disabled,
    modal: depth > 0 && chance(0.03),
    stops: chance(0.15),
    children,
  };
}
const scene = (pick: Random): Box => ({
  ...box(pick, 'root', 0),
  left: 0,
  top: 0,
  width,
  height,
  layer: false,
  pose: rest,
  clip: false,
});
const reposed = (pick: Random, from: Box): Box => ({
  ...from,
  pose: from.layer ? pose(pick) : rest,
  children: from.children.map((child) => reposed(pick, child)),
});
/** The opacity that a layer's commands carry, as the single-precision number that they hold. */
const opacity = (tag: number) => Math.fround(1 - tag / 1024);
const tagged = (from: Box): Box => {
  const order = new Map(paths(from).map((path, i) => [path.at(-1), i]));
  const tag = (each: Box): Box => ({ ...each, tag: order.get(each) ?? 0, children: each.children.map(tag) });
  return tag(from);
};
const without = (from: Box, id: string): Box => ({
  ...from,
  children: from.children.filter((child) => child.id !== id).map((child) => without(child, id)),
});

/** One contact's path: constant acceleration, whose exact velocity a fit of its samples must recover. */
function contact({ between }: Random, from: Sample, start: number) {
  const [vx, vy, ax, ay] = [between(-600, 600), between(-600, 600), between(-4000, 4000), between(-4000, 4000)];
  return (step: number) => {
    const t = (step * 15) / 1000;
    const x = from.x + vx * t + (ax * t * t) / 2,
      y = from.y + vy * t + (ay * t * t) / 2;
    const velocity = step > 1 ? ([vx + ax * t, vy + ay * t] as const) : ([(x - from.x) / t, (y - from.y) / t] as const);
    return { x, y, velocity, timeStamp: start + step * 15 };
  };
}

/**
 * `painted`: the runtime places layers itself. `recorded`: the host reads their placement from the drawn
 * commands. `moving`: the host shows layers somewhere the runtime has not drawn them, as during an animation.
 */
async function replay(seed: number, placement: 'painted' | 'recorded' | 'moving') {
  const pick = random(seed);
  const { between, chance } = pick;
  const host = createHeadlessHost({ width, height });
  const renderer = new RecordingRenderer({ version: 2 });
  let shown: PresentedTransforms = {};
  if (placement !== 'painted')
    Object.assign(host, {
      presentedTransforms: () => shown,
    });
  const errors: unknown[] = [];
  const ui = createPortableUI({
    host,
    renderer,
    layout: await YogaLayout.load(new Uint8Array(await wasm)),
    fonts: new FontBook(),
    onError: (error) => errors.push(error),
  });
  const log: Entry[] = [];
  const release = host.releasePointer;
  host.releasePointer = (id) => {
    release(id);
    log.push({ kind: 'release' });
  };
  const element = (from: Box): ReactNode => {
    const record = (kind: 'down' | 'move' | 'up' | 'cancel' | 'wheel') => (e: UIPointerEvent | UIWheelEvent) => {
      const { localX, localY } = e;
      log.push({
        kind,
        id: from.id,
        localX,
        localY,
        velocityX: ('velocityX' in e && e.velocityX) || 0,
        velocityY: ('velocityY' in e && e.velocityY) || 0,
        shiftKey: !!e.shiftKey,
        ctrlKey: !!e.ctrlKey,
        altKey: !!e.altKey,
        metaKey: !!e.metaKey,
      });
      if (from.stops) e.stopPropagation();
    };
    const pointer = from.on === 'pointer';
    return (
      <View
        key={from.id}
        layer={from.layer}
        block={from.block}
        disabled={from.disabled}
        modal={from.modal}
        style={{
          position: 'absolute',
          left: from.left,
          top: from.top,
          width: from.width,
          height: from.height,
          ...(from.layer && {
            opacity: opacity(from.tag),
            translateX: from.pose.x,
            translateY: from.pose.y,
            scaleX: from.pose.scaleX,
            scaleY: from.pose.scaleY,
            rotate: from.pose.turn,
            anchorX: from.pose.anchorX,
            anchorY: from.pose.anchorY,
          }),
          overflow: from.clip ? 'hidden' : 'visible',
          background: '#123',
        }}
        onHover={
          pointer || from.on === 'hover'
            ? (over) => {
                log.push({ kind: 'hover', id: from.id, over });
              }
            : undefined
        }
        onPointerDown={pointer ? record('down') : undefined}
        onPointerMove={pointer ? record('move') : undefined}
        onPointerUp={pointer ? record('up') : undefined}
        onPointerCancel={pointer ? record('cancel') : undefined}
        onWheel={pointer || from.on === 'wheel' ? record('wheel') : undefined}
      >
        {from.children.map(element)}
      </View>
    );
  };
  function Scene({ of, ready }: { of: Box; ready: () => void }) {
    useLayoutEffect(ready, [ready]);
    return element(of);
  }
  const render = (of: Box) => new Promise<void>((ready) => ui.render(<Scene of={of} ready={ready} />));
  const writer = new RangeWriter(1),
    reader = new RangeReader(1);
  /** Draw a frame, and read as the host does which layers it holds and where they were drawn. */
  const frame = () => {
    ui.frame();
    const ids = new Map<number, number>();
    let recorded: PresentedTransforms = {};
    // The host receives bytes, and resolves the layers that a frame reuses from the one before.
    writer.acknowledge(
      reader.accept(writer.stage(renderer.frame, 1, new Map()), new Map(), ({ commands, ...rest }) => {
        recorded = presentedLayers({ ...rest, commands }, 1);
        for (let i = 0; i < commands.length; i += DRAW_COMMAND_STRIDE)
          if (commands[i] === DrawOp.LayerOpen) ids.set(nth(commands, i + layerFields.opacity), nth(commands, i + 1));
      }),
    );
    return { ids, recorded };
  };
  /** Draw `of`, place its layers where the host shows them, and let the runtime notice. */
  const present = (of: Box, hidden?: string) => {
    const { ids, recorded } = frame();
    model.gone.clear();
    if (placement === 'moving') {
      const placed: Record<number, PresentedTransforms[number]> = {};
      for (const path of paths(of)) {
        const last = path.at(-1);
        if (!last?.layer) continue;
        // The runtime draws no layer that it expects outside the surface, so the host has none to show.
        const id = last.id === hidden ? undefined : ids.get(opacity(last.tag));
        if (id === undefined) {
          model.gone.add(last.id);
          continue;
        }
        const [x, y] = toSurface(path, 0, 0),
          [right, down] = toSurface(path, 1, 0),
          [across, below] = toSurface(path, 0, 1);
        placed[id] = [right - x, down - y, across - x, below - y, x, y];
      }
      shown = placed;
    } else shown = recorded;
    frame();
    model.show(of);
  };

  let current = tagged(scene(pick));
  const model = new PointerModel(current);
  const covered = new Set<string>();
  const agree = () => {
    expect(errors).toEqual([]);
    const context = `seed ${seed}, ${placement}`;
    expect(
      log.map(({ kind, ...entry }) => [kind, 'id' in entry ? entry.id : '']),
      context,
    ).toEqual(model.log.map(({ kind, ...entry }) => [kind, 'id' in entry ? entry.id : '']));
    for (const [i, entry] of model.log.entries()) {
      covered.add(entry.kind);
      const actual = nth(log, i);
      for (const [key, value] of Object.entries(entry)) {
        const other: unknown = Reflect.get(actual, key);
        if (typeof value !== 'number') expect(other, `${context}: ${key}`).toBe(value);
        // Recorded commands hold single-precision numbers.
        else expect(Math.abs(Number(other) - value), `${context}: ${entry.kind} ${key}`).toBeLessThan(0.01);
      }
    }
    log.length = 0;
    model.log.length = 0;
  };
  const clear = (of: Box, x: number, y: number) => clearance(of, x, y) > 0.05;
  const sample = (): Sample => {
    for (;;) {
      const x = between(1, width - 1),
        y = between(1, height - 1);
      if (clear(current, x, y)) return { x, y, ...modifiers() };
    }
  };
  const modifiers = () => ({
    shiftKey: chance(0.5),
    ctrlKey: chance(0.5),
    altKey: chance(0.5),
    metaKey: chance(0.5),
  });
  const send = (type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', at: Sample, timeStamp: number) => {
    host.dispatch({
      ...at,
      type,
      timeStamp,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
    });
  };
  /** Show the scene another way while the pointer rests at a point. */
  const change = async (next: Box, pointer?: Sample) => {
    if (pointer && !clear(next, pointer.x, pointer.y)) return;
    if (placement !== 'moving' || paths(next).length !== paths(current).length) {
      await render(next);
    }
    current = next;
    present(next);
  };
  try {
    await render(current);
    present(current);
    agree();
    let time = 0;
    for (let round = 0; round < 6; round++) {
      let at = sample();
      send('pointermove', at, (time += 200));
      model.move(at, [0, 0]);
      agree();
      await change(reposed(pick, current), at);
      agree();
      at = sample();
      host.dispatch({ ...at, type: 'wheel', deltaX: 0, deltaY: 1, deltaZ: 0, deltaMode: 0 });
      model.wheel(at);
      agree();
      at = sample();
      send('pointerdown', at, (time += 200));
      model.down(at);
      agree();
      const travel = contact(pick, at, time);
      const steps = pick.whole(0, 5);
      let step = 1;
      for (; step <= steps; step++) {
        const { velocity, timeStamp, x, y } = travel(step);
        if (!clear(current, x, y)) break;
        at = { x, y, ...modifiers() };
        send('pointermove', at, (time = timeStamp));
        model.move(at, velocity);
        agree();
      }
      const held = paths(current).find((path) => path.at(-1)?.id === model.captured);
      const layer = held?.findLast((each) => each.layer);
      const end = pick.whole(0, 3);
      if (end === 0 && held && model.captured !== 'root') {
        await change(without(current, model.captured ?? ''), at);
        covered.add('removed');
      } else if (end === 1 && layer && placement === 'moving') {
        present(current, layer.id);
        agree();
        await change(current);
        covered.add('left the screen');
      } else if (end === 2) {
        send('pointercancel', at, time);
        model.cancel(at);
      } else {
        // It lifts a moment after its last move, from the same place on its path.
        const { velocity, timeStamp, x, y } = travel(step);
        at = { x, y, ...modifiers() };
        send('pointerup', at, (time = timeStamp));
        model.up(at, velocity);
      }
      agree();
      expect(host.hasPointerCapture(1)).toBe(false);
    }
    return covered;
  } finally {
    ui.destroy();
  }
}

test.each(['painted', 'recorded', 'moving'] as const)(
  'routes every pointer event as an independent model of the scene predicts (%s placement)',
  async (placement) => {
    const covered = new Set<string>();
    for (let seed = 1; seed <= 100; seed++) for (const kind of await replay(seed, placement)) covered.add(kind);
    const endings = placement === 'moving' ? ['removed', 'left the screen'] : ['removed'];
    expect([...covered].sort()).toEqual(
      ['cancel', 'down', 'hover', 'move', 'release', 'up', 'wheel', ...endings].sort(),
    );
  },
);
