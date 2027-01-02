import type { LayerAnimation } from '../../platform/contracts.ts';
import { layerFields, type LayerField } from '../../platform/draw-ops.ts';
import type { AnimationSpec, Curve } from '../../motion/spec.ts';
import type { AddImage, Axis, Commit, Message, Result } from './messages.ts';

// The other side of native/compositor/wire.cpp. A message is its kind, then its fields. Lists start with
// their length, and NaN stands for a value that was left out.

const axes: readonly Axis[] = ['x', 'y'];
const phases = { 1: 'started', 2: 'interrupted', 3: 'completed' } as const;
const fieldNames = new Map<number, string>(Object.entries(layerFields).map(([name, at]) => [at, name]));
const isField = (name: string | undefined): name is LayerField =>
  name !== undefined && Object.hasOwn(layerFields, name);

function encodeCurve(curve: Curve | undefined): number[] {
  if (curve === undefined) return [0];
  if (curve === 'linear') return [1];
  if (curve === 'platform') return [2];
  return 'steps' in curve ? [4, curve.steps, Number(curve.jump === 'start')] : [3, ...curve.cubicBezier];
}
function scalar(value: unknown): number {
  if (typeof value !== 'number') throw new Error('The compositor animates one number at a time');
  return value;
}
function encodeSpec(spec: AnimationSpec | undefined): number[] {
  if (!spec) return [0];
  const { delay = 0, repeat = 0, autoreverse = false, speed = 1 } = spec;
  const modifiers = [delay, repeat === 'forever' ? NaN : repeat, Number(autoreverse), speed];
  switch (spec.type) {
    case 'timing': {
      const duration = spec.duration === 'platform' ? NaN : spec.duration;
      return [1, ...modifiers, duration, ...encodeCurve(spec.curve), Number(spec.additive ?? false)];
    }
    case 'spring':
      return 'mass' in spec
        ? [3, ...modifiers, spec.mass, spec.stiffness, spec.damping]
        : [2, ...modifiers, spec.response ?? NaN, spec.dampingFraction ?? NaN];
    case 'keyframes':
      return [
        ...[4, ...modifiers, spec.duration, spec.frames.length],
        ...spec.frames.flatMap(({ offset, value, curve }) => [offset, scalar(value), ...encodeCurve(curve)]),
      ];
    case 'decay':
      return [5, ...modifiers, spec.rate ?? 0.998];
  }
}
/** Whether the compositor can play a change. It moves layers, not what is inside them. */
export const movesLayer = ({ property }: LayerAnimation) => isField(property);

function encodeAnimation({ layer, property, target, from, velocity, spec, id }: LayerAnimation): number[] {
  if (!isField(property)) throw new Error(`The compositor cannot animate ${property}`);
  return [
    ...[layer, layerFields[property], scalar(target)],
    ...[from === undefined ? NaN : scalar(from), velocity === undefined ? NaN : scalar(velocity)],
    ...[Number(spec?.reducedMotion !== 'keep'), id ?? 0, ...encodeSpec(spec)],
  ];
}

export interface Packet {
  fields: number[];
  commands?: Float32Array;
  pixels?: Uint8Array;
}
function encodeCommit(kind: number, picture: Omit<Commit, 'type'>): Packet {
  const { sequence, base, time, width, height, physicalWidth, physicalHeight, commands } = picture;
  const { images, animations, scrolls } = picture;
  return {
    fields: [
      ...[kind, sequence, base, time, width, height, physicalWidth, physicalHeight, 2],
      ...[images.length, ...images],
      ...[animations.length, ...animations.flatMap(encodeAnimation)],
      ...[scrolls.length, ...scrolls.flatMap(({ layer, axis, limit }) => [layer, axes.indexOf(axis), limit])],
    ],
    commands,
  };
}
/** `name` gives the module's number for a texture. */
export function encode(message: Message, name?: (texture: AddImage['source']) => number): Packet {
  switch (message.type) {
    case 'sketch':
      return encodeCommit(11, { sequence: 1, base: 0, animations: [], scrolls: [], ...message.picture });
    case 'commit':
      return encodeCommit(1, message);
    case 'image': {
      const { id, width, height, source } = message;
      if (source instanceof Uint8Array) return { fields: [2, id, width, height, 0], pixels: source };
      if (!name) throw new Error('A texture needs a name');
      return { fields: [2, id, width, height, name(source)] };
    }
    case 'release':
      return { fields: [3, message.id] };
    case 'scroll-by':
      return { fields: [4, message.layer, axes.indexOf(message.axis), message.distance, message.time] };
    case 'scroll-to':
      return { fields: [5, message.layer, axes.indexOf(message.axis), message.offset, message.time] };
    case 'fling':
      return { fields: [6, message.layer, axes.indexOf(message.axis), message.velocity, message.time] };
    case 'reduce-motion':
      return { fields: [7, Number(message.enabled), message.time] };
    case 'present':
      return { fields: [8, message.time] };
    case 'omit':
      return { fields: [9, message.layers.length, ...message.layers] };
    case 'capture': {
      const { layer, x, y, width, height, scale, time } = message;
      return { fields: [10, layer, x, y, width, height, scale, time] };
    }
  }
}

export function decode(fields: Float64Array): Result[] {
  const results: Result[] = [];
  let at = 0;
  const next = () => {
    const value = fields[at++];
    if (value === undefined) throw new Error('The compositor sent half a result');
    return value;
  };
  const axis = () => (next() ? 'y' : 'x');
  while (at < fields.length) {
    const kind = next();
    switch (kind) {
      case 1:
        results.push({ type: 'accepted', sequence: next() });
        break;
      case 2:
        results.push({ type: 'refused', sequence: next(), reason: next() });
        break;
      case 3: {
        const code = next();
        const layer = next();
        const property = fieldNames.get(next());
        if ((code !== 1 && code !== 2 && code !== 3) || !isField(property))
          throw new Error('The compositor sent unknown motion');
        results.push({
          ...{ type: 'moved', phase: phases[code], layer, property },
          ...{ id: next(), value: next(), velocity: next() },
        });
        break;
      }
      case 4:
        results.push({
          ...{ type: 'scrolled', layer: next(), axis: axis() },
          ...{ offset: next(), velocity: next(), time: next(), moving: next() !== 0 },
        });
        break;
      case 5:
        results.push({ type: 'failed' });
        break;
      default:
        throw new Error(`The compositor sent an unknown result: ${kind}`);
    }
  }
  return results;
}
