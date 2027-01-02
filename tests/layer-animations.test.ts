import { describe, expect, it } from 'vitest';
import { LayerAnimations } from '../src/platform/layer-animations.ts';

const layers = new Set([1, 2]);
const linear = { type: 'timing', duration: 100, curve: 'linear' } as const;

describe('LayerAnimations', () => {
  it('tells where a layer will be without moving it there', () => {
    const motion = new LayerAnimations();
    motion.submit([{ layer: 1, property: 'translateX', from: 0, target: 50, spec: linear }], layers, 1000);
    expect(motion.ahead(1, 'translateX', 1050)).toBe(25);
    expect(motion.ahead(1, 'translateX', 9000)).toBe(50);
    expect(motion.presented(1, 'translateX')).toBe(0);
    expect(motion.running()).toBe(true);
    expect(motion.ahead(1, 'opacity', 1050)).toBeUndefined();
    expect(motion.takeEvents()).toEqual([]);
  });
  it('matches what it shows when that time comes, also for a spring that took over', () => {
    const motion = new LayerAnimations();
    const spring = { type: 'spring', response: 300, dampingFraction: 0.5 } as const;
    motion.submit([{ layer: 1, property: 'translateX', from: 0, target: 100, spec: spring }], layers, 0);
    motion.submit([{ layer: 1, property: 'translateX', target: -40, spec: spring }], layers, 90);
    const ahead = motion.ahead(1, 'translateX', 200);
    motion.sample(200);
    expect(motion.presented(1, 'translateX')).toBe(ahead);
  });
  it('knows when the last property comes to rest', () => {
    const motion = new LayerAnimations();
    const longer = { ...linear, duration: 250, delay: 50 };
    motion.submit(
      [
        { layer: 1, property: 'translateX', from: 0, target: 50, spec: linear },
        { layer: 1, property: 'opacity', from: 0, target: 1, spec: longer },
        { layer: 2, property: 'opacity', from: 0, target: 1, spec: { ...linear, repeat: 'forever' } },
      ],
      layers,
      1000,
    );
    expect(motion.restsAt(1, ['translateX'])).toBe(1100);
    expect(motion.restsAt(1, ['translateX', 'opacity'])).toBe(1300);
    expect(motion.restsAt(2, ['opacity'])).toBe(Infinity);
    expect(motion.restsAt(2, ['translateX'])).toBe(-Infinity);
    motion.sample(1150);
    expect(motion.restsAt(1, ['translateX'])).toBe(-Infinity);
  });
});
