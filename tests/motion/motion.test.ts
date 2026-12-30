import { test } from 'vitest';
import assert from 'node:assert/strict';
import vectors from '../fixtures/motion/vectors.json' with { type: 'json' };
import { activeDuration, sample, sampleVector, type VectorSpec } from '../../src/motion/sample.ts';
import { steps } from '../../src/motion/curves.ts';
import { oscillator, springParameters } from '../../src/motion/spring.ts';
import { defaultMotion, type AnimationSpec, type MotionValue } from '../../src/motion/spec.ts';
import { toVector } from '../../src/motion/values.ts';

const close = (actual: readonly number[], expected: readonly number[], tolerance: number, message: string) => {
  assert.equal(actual.length, expected.length, message);
  actual.forEach((value, i) =>
    assert.ok(
      Math.abs(value - expected[i]!) <= tolerance,
      `${message}: component ${i} is ${value}, not ${expected[i]}`,
    ),
  );
};

test('the evaluator reproduces the shared vectors', () => {
  for (const vector of vectors as unknown as {
    name: string;
    spec: AnimationSpec;
    from: MotionValue;
    to: MotionValue;
    elapsed: number;
    initialVelocity?: MotionValue;
    expect: { value: MotionValue; velocity: MotionValue; settled: boolean };
  }[]) {
    const result = sample(vector.spec, vector.from, vector.to, vector.elapsed, vector.initialVelocity);
    const label = `${vector.name} at ${vector.elapsed} ms`;
    close(toVector(result.value), toVector(vector.expect.value), 1e-4, `${label}: value`);
    close(toVector(result.velocity), toVector(vector.expect.velocity), 1e-4, `${label}: velocity`);
    assert.equal(result.settled, vector.expect.settled, `${label}: settled`);
  }
});

const specs: [string, VectorSpec, number[], number[], number[]?][] = [
  ['timing', { type: 'timing', duration: 300 }, [0], [10]],
  ['bezier', { type: 'timing', duration: 300, curve: { cubicBezier: [0.34, 1.56, 0.64, 1] } }, [0], [10]],
  ['keyframes', { type: 'keyframes', duration: 400, frames: [{ offset: 0.4, value: [7], curve: 'linear' }] }, [0], [3]],
  ['underdamped spring', { type: 'spring', response: 400, dampingFraction: 0.4 }, [0], [10], [5]],
  ['critical spring', { type: 'spring', response: 400, dampingFraction: 1 }, [0], [10], [-20]],
  ['overdamped spring', { type: 'spring', response: 400, dampingFraction: 2 }, [0], [10], [30]],
  ['decay', { type: 'decay', rate: 0.995 }, [0], [0], [800]],
];

test('velocity is the derivative of the value', () => {
  for (const [name, spec, from, to, velocity] of specs) {
    for (const t of [20, 90, 170, 260]) {
      const h = 1e-3;
      const before = sampleVector(spec, from, to, t - h, velocity).value[0]!;
      const after = sampleVector(spec, from, to, t + h, velocity).value[0]!;
      const derivative = ((after - before) / (2 * h)) * 1000;
      const reported = sampleVector(spec, from, to, t, velocity).velocity[0]!;
      assert.ok(Math.abs(derivative - reported) <= 1e-3 * Math.max(1, Math.abs(reported)), `${name} at ${t} ms`);
    }
  }
});

test('a spring solves m·x″ + c·x′ + k·x = 0', () => {
  for (const dampingFraction of [0, 0.3, 1, 1.8]) {
    const parameters = springParameters({ type: 'spring', response: 350, dampingFraction }, defaultMotion);
    const motion = oscillator(parameters);
    for (const t of [0.01, 0.1, 0.3]) {
      const h = 1e-5;
      const [x, v] = motion.at(4, -9, t);
      const acceleration = (motion.at(4, -9, t + h)[1] - motion.at(4, -9, t - h)[1]) / (2 * h);
      const residual = parameters.mass * acceleration + parameters.damping * v + parameters.stiffness * x;
      assert.ok(Math.abs(residual) < 1e-3 * parameters.stiffness, `ζ ${dampingFraction} at ${t} s: ${residual}`);
    }
  }
});

test('a spring retargeted mid-flight keeps its velocity, so the curve has no corner', () => {
  const spec: VectorSpec = { type: 'spring', response: 450, dampingFraction: 0.7 };
  const switchAt = 120;
  const flight = sampleVector(spec, [0], [100], switchAt);
  // The new animation starts from the value and velocity on screen.
  const retarget = (t: number) => sampleVector(spec, flight.value, [30], t - switchAt, flight.velocity);
  const start = retarget(switchAt);
  close(start.value, flight.value, 1e-9, 'value at the switch');
  close(start.velocity, flight.velocity, 1e-9, 'velocity at the switch');
  const h = 0.01;
  const left = ((flight.value[0]! - sampleVector(spec, [0], [100], switchAt - h).value[0]!) / h) * 1000;
  const right = ((retarget(switchAt + h).value[0]! - flight.value[0]!) / h) * 1000;
  assert.ok(Math.abs(left - right) < 0.01 * Math.abs(left), `slopes ${left} and ${right} meet`);
});

test("the painter's tweens are timing specs", () => {
  // The painter's tween before specs: from + (to − from)·(1 − (1 − p)³).
  const tween = (p: number) => 2 + (12 - 2) * (1 - Math.pow(1 - p, 3));
  for (const elapsed of [0, 30, 125, 249, 250, 400])
    close(
      sampleVector({ type: 'timing', duration: 250 }, [2], [12], elapsed).value,
      [tween(Math.min(1, elapsed / 250))],
      1e-12,
      `transition at ${elapsed} ms`,
    );
  // 'platform' used the host's Bézier: CSS ease, cubic-bezier(0.25, 0.1, 0.25, 1), is 0.8024 at 0.5.
  const platform = sampleVector(
    { type: 'timing', duration: 250, curve: { cubicBezier: [0.25, 0.1, 0.25, 1] } },
    [0],
    [1],
    125,
  );
  assert.ok(Math.abs(platform.value[0]! - 0.8024033877) < 1e-6);
  // enter: the offset value at mount, the target after delay + duration.
  const enter = { type: 'timing', duration: 420, delay: 80 } as const;
  assert.equal(sampleVector(enter, [0.4], [1], 50).value[0], 0.4);
  assert.equal(sampleVector(enter, [0.4], [1], 80 + 420).value[0], 1);
});

test('reversed keyframes end at their explicit first frame', () => {
  const result = sample<number>(
    {
      type: 'keyframes',
      duration: 100,
      repeat: 1,
      autoreverse: true,
      frames: [
        { offset: 0, value: 20 },
        { offset: 1, value: 100 },
      ],
    },
    0,
    100,
    200,
  );
  assert.deepEqual(result, { value: 20, velocity: 0, settled: true });
});

test('coincident endpoint handles retain the limiting Bézier slope', () => {
  const spec = { type: 'timing', duration: 1000, curve: { cubicBezier: [0, 0, 1, 1] } } as const;
  assert.equal(sample<number>(spec, 0, 100, 0).velocity, 100);
  assert.equal(sample<number>(spec, 0, 100, 500, 100).value, 50);
  assert.equal(sample<number>({ ...spec, autoreverse: true, repeat: 1 }, 0, 100, 1000).velocity, -100);
});

test('physical velocity stays in real seconds at different playback speeds', () => {
  for (const type of ['spring', 'decay'] as const)
    for (const speed of [0.5, 2]) {
      const spec = type === 'spring' ? ({ type, speed } as const) : ({ type, speed } as const);
      const start = sample<number>(spec, 20, 100, 0, 30);
      assert.ok(Math.abs(start.velocity - 30) < 1e-8);
      const duration = activeDuration(spec, [20], [100], [30]);
      assert.equal(sample<number>(spec, 20, 100, duration, 30).settled, true);
      assert.equal(sample<number>(spec, 20, 100, duration - 0.01, 30).settled, false);
    }
});

test('playback speed does not prematurely settle physical velocity', () => {
  const result = sample<number>({ type: 'decay', speed: 2 }, 0, 0, 0, 0.1);
  assert.equal(result.settled, false);
  assert.equal(result.velocity, 0.1);
});
test('decay stays within position tolerance when it settles', () => {
  const spec = { type: 'decay', rate: 0.999999 } as const;
  const end = activeDuration(spec, [0], [0], [1000]);
  const position = (time: number) => sample<number>(spec, 0, 0, time, 1000).value;
  assert.ok(Math.abs(position(end) - position(end - 0.01)) < 0.00101);
});
test('stationary linear Bézier handles keep the velocity at the midpoint', () => {
  assert.equal(
    sample<number>({ type: 'timing', duration: 1000, curve: { cubicBezier: [1, 1, 0, 0] } }, 0, 100, 500).velocity,
    100,
  );
});

test('the reported duration finishes a stepped animation at fractional playback speeds', () => {
  const spec = { type: 'timing', duration: 1000, speed: 2.7, curve: { steps: 1 } } as const;
  const end = activeDuration(spec, [0], [1]);
  assert.equal(sample<number>(spec, 0, 1, end - 0.001).settled, false);
  assert.deepEqual(sample<number>(spec, 0, 1, end), { value: 1, velocity: 0, settled: true });
});

test('timing remains accurate on either side of a stationary Bézier coordinate', () => {
  const spec = { type: 'timing', duration: 1000, curve: { cubicBezier: [1, 0, 0, 1] } } as const;
  for (const ms of [499.9989, 499.999, 500, 500.001, 500.0011]) {
    const t = 0.5 + Math.cbrt((ms / 1000 - 0.5) / 4);
    const expected = 100 * t * t * (3 - 2 * t);
    assert.ok(Math.abs(sample<number>(spec, 0, 100, ms).value - expected) < 1e-6);
  }
});

test('repeat boundaries use the elapsed clock even at fractional speeds', () => {
  const spec = { type: 'timing', duration: 1000, curve: 'linear', speed: 2.7, repeat: 4 } as const;
  for (const delay of [0, 137.25]) {
    for (let i = 1; i <= 4; i++) {
      const edge = delay + (i * spec.duration) / spec.speed;
      assert.ok(sample<number>({ ...spec, delay }, 0, 100, edge - 1e-7).value > 99.99);
      assert.equal(sample<number>({ ...spec, delay }, 0, 100, edge).value, 0);
      const reversed = sample<number>({ ...spec, delay, autoreverse: true }, 0, 100, edge);
      assert.equal(reversed.value, i % 2 ? 100 : 0);
      assert.equal(reversed.velocity, i % 2 ? -270 : 270);
    }
  }
});

test('step edges use the same clock as the end of a fractional run', () => {
  const spec = { type: 'timing', duration: 0.1, repeat: 5, curve: { steps: 1 } } as const;
  const end = activeDuration(spec, [0], [1]);
  assert.ok(0.6 < end);
  assert.equal(sample<number>(spec, 0, 1, 0.6).value, 0);
  assert.equal(sample<number>(spec, 0, 1, end).value, 1);
});
test('direct step easing and clock sampling agree where multiplying progress rounds down', () => {
  const spec = { type: 'timing', duration: 100, curve: { steps: 100 } } as const;
  assert.equal(steps(100).at(0.29), 0.29);
  assert.equal(sample<number>(spec, 0, 1, 29).value, 0.29);
  assert.equal(sample<number>(spec, 0, 1, 29 - 1e-12).value, 0.28);
});
