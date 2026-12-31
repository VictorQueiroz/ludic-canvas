import { describe, expect, it } from 'vitest';
import { RUBBER_BAND, overscrollFor, springAt, stepOverscroll, stretchFor, wheelScroll } from '../src/scroll.ts';
import { trackpadLike } from '../src/runtime/input.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';
import { FontBook } from '../src/gfx/font.ts';
import { HostNode, type RuntimeContext } from '../src/runtime/nodes.ts';
import { FixedLayout } from './support/fixed-layout.ts';

function region(contentHeight = 1000, h = 200) {
  const layout = new FixedLayout();
  const ctx: RuntimeContext = { layout, fonts: new FontBook(), textScale: 1, invalidate() {} };
  const node = new HostNode('view', { style: { overflow: 'scroll' } }, ctx);
  node.box = { x: 0, y: 0, w: 100, h };
  node.contentHeight = contentHeight;
  return node;
}

describe('the rubber band', () => {
  it('resists more the further it goes, and inverts', () => {
    const a = stretchFor(50, 200),
      b = stretchFor(100, 200);
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(50);
    expect(b - a).toBeLessThan(a);
    expect(stretchFor(1e9, 200)).toBeLessThan(200);
    expect(stretchFor(-50, 200)).toBeCloseTo(-a);
    expect(overscrollFor(a, 200)).toBeCloseTo(50);
  });

  it('stretches elastic wheels past the ends, clamps others, and springs back once input stops', () => {
    const n = region();
    expect(wheelScroll(n, -60, true, 0)).toBe(true);
    expect(n.scrollY).toBe(0);
    expect(n.overscrollY).toBeCloseTo(stretchFor(-60, 200));
    // Back the other way: the stretch goes first, then the content scrolls.
    expect(wheelScroll(n, 100, true, 10)).toBe(true);
    expect(n.overscrollY).toBe(0);
    expect(n.scrollY).toBeCloseTo(40);
    // A mouse wheel clamps and lets the page have the wheel at the end.
    const m = region();
    expect(wheelScroll(m, -60, false, 0)).toBe(false);
    expect(m.overscrollY).toBe(0);
    // Content that fits never stretches.
    expect(wheelScroll(region(100), -60, true, 0)).toBe(false);
    // Spring-back: held while input continues, then critically damped to rest.
    const s = region();
    wheelScroll(s, -80, true, 0);
    const stretched = s.overscrollY;
    expect(stepOverscroll(s, RUBBER_BAND.idleMs - 10)).toBe(true);
    expect(s.overscrollY).toBe(stretched);
    stepOverscroll(s, RUBBER_BAND.idleMs);
    stepOverscroll(s, RUBBER_BAND.idleMs + 100);
    expect(Math.abs(s.overscrollY)).toBeLessThan(Math.abs(stretched) * 0.35);
    let t = RUBBER_BAND.idleMs + 100;
    while (stepOverscroll(s, (t += 16)));
    expect(s.overscrollY).toBe(0);
    expect(t - RUBBER_BAND.idleMs).toBeLessThan(800);
  });

  /** Run a wheel stream (one delta every 16 ms from `start`), stepping the spring each frame until `until`. */
  function play(n: HostNode, deltas: number[], start = 0, until = 2000) {
    const trace: number[] = [];
    for (let t = start, i = 0; t <= until; t += 16, i++) {
      if (i < deltas.length) wheelScroll(n, nth(deltas, i), true, t);
      stepOverscroll(n, t);
      trace.push(n.overscrollY);
    }
    return trace;
  }
  /** When the stretch was last non-zero (ms from the stream's start). */
  const settledAt = (trace: number[]) => (trace.findLastIndex((v) => v !== 0) + 1) * 16;
  /** macOS momentum after a flick, as browsers coalesce it per frame: decaying, with frames carrying two events. */
  const momentum = (from: number, frames: number) =>
    Array.from({ length: frames }, (_, i) => from * 0.95 ** i * (i % 3 === 1 ? 2 : 1));

  it('a flick into an end bounces once and ignores the rest of its momentum, however it jitters', () => {
    const n = region();
    n.scrollY = 120;
    // A second and a half of momentum (90 frames) toward the top.
    const trace = play(n, momentum(-40, 90));
    expect(n.scrollY).toBe(0);
    const deepest = Math.min(...trace);
    expect(deepest).toBeLessThan(-5);
    expect(deepest).toBeGreaterThan(-70);
    // Home in about half a second from reaching the top, a second before the momentum ends.
    expect(settledAt(trace)).toBeLessThan(800);
    expect(trace.slice(60).every((v) => v === 0)).toBe(true);
    // The spring: outward first, then home.
    expect(springAt(0, -3000, 0.08)).toBeLessThan(-20);
    expect(Math.abs(springAt(0, -3000, 0.6))).toBeLessThan(0.5);
  });

  it('a slow momentum tail reaching an end bounces too, and the bottom does the same', () => {
    const n = region();
    n.scrollY = 6;
    const trace = play(n, momentum(-3, 120));
    expect(settledAt(trace)).toBeLessThan(700);
    expect(Math.min(...trace)).toBeGreaterThan(-20);
    const b = region();
    b.scrollY = 700;
    const down = play(b, momentum(30, 90));
    expect(b.scrollY).toBe(800);
    expect(Math.max(...down)).toBeGreaterThan(5);
    expect(settledAt(down)).toBeLessThan(900);
  });

  it('a pull from the end stretches while the fingers drive it, and lets go when their momentum takes over', () => {
    const n = region();
    // Fingers pulling steadily: the stretch follows (with resistance) and holds.
    const pull = Array.from({ length: 30 }, () => -4);
    const held = play(n, pull, 0, 30 * 16);
    expect(held.at(-1)).toBeLessThan(-30);
    expect(held.at(-1)).toBeCloseTo(stretchFor(-120, 200));
    // The same pull, then released into a second of decaying momentum: home well before that momentum ends.
    const m = region();
    const trace = play(m, [...Array.from({ length: 15 }, () => -12), ...momentum(-12, 60).map((d, i) => d * 0.9 ** i)]);
    expect(Math.min(...trace)).toBeLessThan(-30);
    expect(settledAt(trace)).toBeLessThan(15 * 16 + 800);
  });

  it('reversing during the ignored momentum scrolls back at once', () => {
    const n = region();
    n.scrollY = 60;
    play(n, momentum(-30, 20), 0, 20 * 16);
    expect(present(n.elastic, 'elastic').momentum).toBe(-1);
    wheelScroll(n, 40, true, 20 * 16 + 8);
    expect(present(n.elastic, 'elastic').momentum).toBe(0);
    expect(n.scrollY + n.overscrollY).toBeGreaterThan(0);
  });

  it('tells trackpads from mouse wheels', () => {
    expect(trackpadLike({ deltaMode: 0, deltaY: 7.5, ctrlKey: false, wheelDeltaY: -22.5 })).toBe(true);
    expect(trackpadLike({ deltaMode: 0, deltaY: 40, ctrlKey: false, wheelDeltaY: -120 })).toBe(true);
    expect(trackpadLike({ deltaMode: 0, deltaY: 100, ctrlKey: false, wheelDeltaY: -120 })).toBe(false);
    expect(trackpadLike({ deltaMode: 0, deltaY: 4, ctrlKey: false, wheelDeltaY: -120 })).toBe(false);
    expect(trackpadLike({ deltaMode: 1, deltaY: 3, ctrlKey: false })).toBe(false);
    expect(trackpadLike({ deltaMode: 0, deltaY: 3, ctrlKey: true, wheelDeltaY: -9 })).toBe(false);
  });
});

it('does not retain stream history for ordinary wheel or native-driver input', () => {
  const n = region();
  wheelScroll(n, -20, true, 10);
  wheelScroll(n, 30, false, 15);
  expect(n.overscrollY).toBe(0);
  expect(n.elastic).toBeUndefined();
  n.scrollDriver = { setExtent() {}, getOffset: () => 0, setOffset() {} };
  wheelScroll(n, -80, true, 20);
  expect(n.scrollY).toBe(0);
  expect(n.overscrollY).toBe(0);
  expect(n.elastic).toBeUndefined();
});
