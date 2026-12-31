import { test } from 'vitest';
import assert from 'node:assert/strict';
import { spring, timing } from '../src/motion/builders.ts';
import { defaultMotion } from '../src/motion/spec.ts';
import {
  resolveSpec,
  transitionAnimates,
  transitionFor,
  type SpecContext,
} from '../src/runtime/motion/transition-spec.ts';

const context: SpecContext = { defaults: defaultMotion, scale: 1, reducedMotion: false };

test('a number and platform keep meaning a timing curve', () => {
  assert.deepEqual(resolveSpec(200, context), { type: 'timing', duration: 200 });
  assert.deepEqual(resolveSpec('platform', context), {
    type: 'timing',
    duration: defaultMotion.duration,
    curve: { cubicBezier: defaultMotion.curve },
  });
  assert.equal(resolveSpec(0, context), undefined, '0 changes at once');
  assert.deepEqual(resolveSpec({ duration: 'platform' }, context), { type: 'timing', duration: 'platform' });
  assert.deepEqual(resolveSpec(spring(), context), { type: 'spring' });
  assert.deepEqual(timing(120, 'linear'), { type: 'timing', duration: 120, curve: 'linear' });
});

test('a map gives each property its spec, and scale falls back for the axes', () => {
  const map = { opacity: spring(), translateY: { duration: 'platform' as const }, scale: 300 };
  assert.deepEqual(transitionFor(map, 'opacity'), { type: 'spring' });
  assert.deepEqual(transitionFor(map, 'translateY'), { duration: 'platform' });
  assert.equal(transitionFor(map, 'translateX'), undefined, 'A property the map leaves out changes at once');
  assert.equal(transitionFor(map, 'scaleX'), 300);
  assert.equal(transitionFor({ scale: 300, scaleY: 100 }, 'scaleY'), 100);
  assert.equal(transitionFor(150, 'rotate'), 150, 'A single spec covers every property');
  assert.ok(transitionAnimates(map));
  assert.ok(!transitionAnimates({ opacity: 0 }));
  assert.ok(!transitionAnimates(0));
});

test('the animation scale lengthens every spec, and Reduce Motion stops movement', () => {
  const slow = { ...context, scale: 2 };
  assert.deepEqual(resolveSpec(200, slow), { type: 'timing', duration: 400 });
  assert.deepEqual(resolveSpec(spring({ response: 300, delay: 10 }), slow), {
    type: 'spring',
    response: 300,
    delay: 20,
    speed: 0.5,
  });
  assert.equal(resolveSpec(spring(), { ...context, scale: 0 }), undefined);
  const reduced = { ...context, reducedMotion: true };
  assert.equal(resolveSpec(spring(), reduced, true), undefined);
  assert.deepEqual(resolveSpec(spring(), reduced, false), { type: 'spring' }, 'A fade keeps animating');
  assert.deepEqual(resolveSpec({ ...spring(), reducedMotion: 'keep' }, reduced, true), {
    type: 'spring',
    reducedMotion: 'keep',
  });
});

import { retarget, settledTween, sampleTween } from '../src/runtime/motion/channel.ts';
import { nth } from './support/narrow.ts';
test('shared scalar keyframes cannot change the dimension of a color channel', () => {
  const color = [0, 0, 0, 1];
  const tween = retarget(
    settledTween([1, 1, 1, 1], 0),
    color,
    { type: 'keyframes', duration: 100, frames: [{ offset: 0.5, value: 3 }] },
    10,
    defaultMotion,
  );
  assert.deepEqual(tween, settledTween(color, 10));
});

test('a reversed channel holds the presentation endpoint without changing the model', () => {
  const spec = timing(100, 'linear', { repeat: 1, autoreverse: true });
  const tween = retarget(settledTween([0], 0), [100], spec, 0, defaultMotion);
  for (const now of [200, 350]) assert.deepEqual(sampleTween(tween, now, defaultMotion).value, [0]);
  assert.deepEqual(tween.to, [100]);
  assert.deepEqual(retarget(tween, [300], spec, 400, defaultMotion).from, [0]);
});

test('a fractional speed restarts the channel on its absolute repeat boundary', () => {
  const start = 141.7;
  const spec = timing(1000, 'linear', { speed: 2.7, repeat: 1 });
  const tween = retarget(settledTween([0], 0), [100], spec, start, defaultMotion);
  const boundary = start + 1000 / 2.7;
  assert.ok(nth(sampleTween(tween, boundary - 0.001, defaultMotion).value, 0) > 99);
  assert.deepEqual(sampleTween(tween, boundary, defaultMotion).value, [0]);
  assert.equal(sampleTween(tween, start + 2000 / 2.7, defaultMotion).running, false);
});
