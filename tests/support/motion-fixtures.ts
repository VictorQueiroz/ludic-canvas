import type {
  AnimationSpec,
  Curve,
  DecaySpec,
  Keyframe,
  KeyframesSpec,
  Modifiers,
  MotionValue,
  PerceptualSpringSpec,
  PhysicalSpringSpec,
  Point,
  TimingSpec,
  Transform,
} from '../../src/motion/spec.ts';
import type { TimelineDescription, TimelineProperty, TimelineTrack } from '../../src/motion/timeline.ts';
import timelines from '../fixtures/motion/timelines.json' with { type: 'json' };
import vectors from '../fixtures/motion/vectors.json' with { type: 'json' };
import {
  array,
  boolean,
  expectShape,
  number,
  oneOf,
  optional,
  record,
  string,
  type Guard,
} from '../../tools/lib/json.ts';
import { either, four, nothing, shape } from './json.ts';

const motionValue = either<MotionValue>(
  number,
  four,
  shape<Point>({ x: number, y: number }),
  shape<Transform>({ translateX: number, translateY: number, scaleX: number, scaleY: number, rotation: number }),
);
const curve = either<Curve>(
  oneOf(['linear', 'platform']),
  shape<{ cubicBezier: [number, number, number, number] }>({ cubicBezier: four }),
  shape<{ steps: number; jump?: 'start' | 'end' }>({ steps: number, jump: optional(oneOf(['start', 'end'])) }),
);
const modifiers: { [K in keyof Modifiers]-?: Guard<Modifiers[K]> } = {
  delay: optional(number),
  repeat: optional(either<number | 'forever'>(number, oneOf(['forever']))),
  autoreverse: optional(boolean),
  speed: optional(number),
  reducedMotion: optional(oneOf(['crossfade', 'instant', 'keep'])),
};
const spec = either<AnimationSpec>(
  shape<TimingSpec>({
    ...modifiers,
    type: oneOf(['timing']),
    duration: either<number | 'platform'>(number, oneOf(['platform'])),
    curve: optional(curve),
    additive: optional(boolean),
  }),
  shape<PhysicalSpringSpec>({
    ...modifiers,
    type: oneOf(['spring']),
    mass: number,
    stiffness: number,
    damping: number,
  }),
  shape<PerceptualSpringSpec>({
    ...modifiers,
    type: oneOf(['spring']),
    response: optional(number),
    dampingFraction: optional(number),
  }),
  shape<KeyframesSpec>({
    ...modifiers,
    type: oneOf(['keyframes']),
    duration: number,
    frames: array(shape<Keyframe>({ offset: number, value: motionValue, curve: optional(curve) })),
  }),
  shape<DecaySpec>({ ...modifiers, type: oneOf(['decay']), rate: optional(number) }),
);

interface Vector {
  name: string;
  spec: AnimationSpec;
  from: MotionValue;
  to: MotionValue;
  elapsed: number;
  initialVelocity?: MotionValue;
  expect: { value: MotionValue; velocity: MotionValue; settled: boolean };
}
export const motionVectors = expectShape(
  vectors,
  array(
    shape<Vector>({
      name: string,
      spec,
      from: motionValue,
      to: motionValue,
      elapsed: number,
      initialVelocity: optional(motionValue),
      expect: shape<Vector['expect']>({ value: motionValue, velocity: motionValue, settled: boolean }),
    }),
  ),
  'vectors.json',
);

const property = oneOf([
  'opacity',
  'transform',
  'cornerRadius',
  'background',
  'translateX',
  'translateY',
  'scaleX',
  'scaleY',
  'rotation',
  'anchorX',
  'anchorY',
]);
const track = shape<TimelineTrack>({
  layer: number,
  property,
  from: motionValue,
  to: motionValue,
  spec,
  units: optional(shape<NonNullable<TimelineTrack['units']>>({ length: optional(number), alpha: optional(number) })),
});
const placed = {
  at: optional(
    shape<NonNullable<TimelineDescription['at']>>({
      label: optional(string),
      edge: optional(oneOf(['start', 'end'])),
      offset: optional(number),
    }),
  ),
  label: optional(string),
};
const description: Guard<TimelineDescription> = (value): value is TimelineDescription => node(value);
const node = either<TimelineDescription>(
  shape<Extract<TimelineDescription, { type: 'step' }>>({ ...placed, type: oneOf(['step']), tracks: array(track) }),
  shape<Extract<TimelineDescription, { type: 'sequence' | 'parallel' }>>({
    ...placed,
    type: oneOf(['sequence', 'parallel']),
    children: array(description),
  }),
  shape<Extract<TimelineDescription, { type: 'stagger' }>>({
    ...placed,
    type: oneOf(['stagger']),
    interval: number,
    children: array(description),
  }),
);

/** JSON has no infinity: `null` marks an unbounded time. */
type Time = number | null;
interface TimelineFixture {
  name: string;
  description: TimelineDescription;
  expect: {
    duration: Time;
    labels: Record<string, { start: Time; end: Time }>;
    tracks: { start: Time; duration: Time }[];
    samples: { time: number; values: { layer: number; property: TimelineProperty; value: MotionValue }[] }[];
  };
}
const time = either<Time>(number, nothing);
type Expected = TimelineFixture['expect'];
type TimelineSample = Expected['samples'][number];
export const motionTimelines = expectShape(
  timelines,
  array(
    shape<TimelineFixture>({
      name: string,
      description,
      expect: shape<Expected>({
        duration: time,
        labels: record(shape<Expected['labels'][string]>({ start: time, end: time })),
        tracks: array(shape<Expected['tracks'][number]>({ start: time, duration: time })),
        samples: array(
          shape<TimelineSample>({
            time: number,
            values: array(shape<TimelineSample['values'][number]>({ layer: number, property, value: motionValue })),
          }),
        ),
      }),
    }),
  ),
  'timelines.json',
);
