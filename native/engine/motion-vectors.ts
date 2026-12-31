/// <reference types="node" />
// Build-only: use the reference sampler to emit inputs and expected outputs together.
import { activeDuration, sampleVector, type VectorSpec } from '../../src/motion/sample.ts';
import { writeFileSync } from 'node:fs';

const start = 137.1,
  delay = 0.7,
  speed = 1.3,
  duration = 91.7;
const limits = [0.01, 0.001],
  from = [-7, 0.83],
  to = [91, 0.25],
  velocity = [27, -0.8];
const interrupted = sampleVector({ type: 'spring', response: 250 }, from, to, 57.2, velocity);
const tracks: [VectorSpec, string][] = [
  [{ type: 'timing', duration }, 'TimingSpec{91.7}'],
  [{ type: 'timing', duration: 0 }, 'TimingSpec{0}'],
  [{ type: 'timing', duration, curve: 'linear', additive: true }, 'TimingSpec{91.7,LinearCurve{},true}'],
  [{ type: 'timing', duration: 'platform', curve: 'platform' }, 'TimingSpec{{},PlatformCurve{}}'],
  [{ type: 'timing', duration, curve: { cubicBezier: [1, 0, 0, 1] } }, 'TimingSpec{91.7,CubicBezierCurve{{1,0,0,1}}}'],
  [{ type: 'timing', duration, curve: { steps: 3, jump: 'start' } }, 'TimingSpec{91.7,StepsCurve{3,true}}'],
  [
    { type: 'keyframes', duration, frames: [{ offset: 0.3, value: [2, 0.4], curve: { steps: 2 } }] },
    'KeyframesSpec{91.7,{{0.3,{2,0.4},StepsCurve{2}}}}',
  ],
  [{ type: 'spring' }, 'SpringSpec{}'],
  [{ type: 'spring', mass: 2, stiffness: 90, damping: 7 }, 'SpringSpec{{},{},SpringParameters{2,90,7}}'],
  [{ type: 'spring', dampingFraction: 1.7 }, 'SpringSpec{{},1.7}'],
  [{ type: 'spring', dampingFraction: 0 }, 'SpringSpec{{},0}'],
  [{ type: 'decay' }, 'DecaySpec{}'],
];
const vector = (v: number[]) => '{' + v.join(',') + '}';
const rows = tracks.map(([track, cpp]) => {
  const spec = { ...track, delay, speed, repeat: 1, autoreverse: true };
  const [a, v] = track.type === 'spring' ? [interrupted.value, interrupted.velocity] : [from, velocity];
  const total = activeDuration(spec, a, to, v, { thresholds: limits });
  const clock = [start + delay, start + total, start + delay + 50];
  for (const offset of [
    0,
    duration / 3,
    duration * 0.3,
    duration * 0.3 + (duration - duration * 0.3) / 2,
    duration / 2,
    duration,
  ]) {
    clock.push(start + (delay + offset / speed), start + (delay + (duration + (duration - offset)) / speed));
  }
  const samples = [...new Set(clock.filter(Number.isFinite).flatMap((t) => [t - 1e-7, t, t + 1e-7]))].map((time) => {
    const s = sampleVector(spec, a, to, time, v, { thresholds: limits, start });
    return '{' + [time, vector(s.value), vector(s.velocity), s.settled].join(',') + '}';
  });
  return (
    '{{' +
    cpp +
    ',{' +
    [delay, 1, false, true, speed].join(',') +
    '}},' +
    [
      start,
      vector(a),
      vector(to),
      vector(v),
      vector(limits),
      Number.isFinite(total) ? total : 'INFINITY',
      '{' + samples.join(',') + '}',
    ].join(',') +
    '}'
  );
});
const [, , output] = process.argv;
if (!output) throw new Error('Usage: motion-vectors.ts <output>');
writeFileSync(output, rows.join(',\n'));
