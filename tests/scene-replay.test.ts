import { test, expect } from 'vitest';
import { interaction, replay, rows, scroll } from './support/scene-replay.tsx';
import { DrawOp, DRAW_COMMAND_STRIDE } from '../src/core.ts';
import { last, nth } from './support/narrow.ts';

type Frames = Awaited<ReturnType<typeof replay>>;
function compare(expected: Frames, actual: Frames) {
  expect(actual.length).toBe(expected.length);
  expected.forEach((frame, index) => {
    for (const field of Object.keys(frame) as (keyof typeof frame)[])
      expect(nth(actual, index)[field], `frame ${index}.${field}`).toEqual(frame[field]);
  });
}

test('input ownership, interaction blends and interrupted movement replay independently', async () => {
  const frames = await replay(interaction);
  compare(frames, await replay(interaction));
  expect(frames.flatMap((f) => f.events)).toEqual(['press', 'focus', 'press']);
  expect(nth(frames, 11).focus).toBe('choice');
  expect(last(frames).focus).toBeUndefined();
  expect(nth(frames, 7).selection).toEqual(['Choice']);
  expect(frames.slice(7, 12).map((frame) => frame.boxes[0]?.y)).toEqual([0, 40, 40, 20, 0]);
  // Hover brightens all three components; pressing fades toward red.
  expect(nth(frames, 3).draw[6]).toBeGreaterThan(nth(nth(frames, 0).draw, 6));
  expect(nth(frames, 5).draw[6]).toBeLessThan(nth(nth(frames, 3).draw, 6));
  expect(nth(frames, 5).draw[8]).toBeLessThan(nth(nth(frames, 3).draw, 8));
  expect(nth(frames, 1).selection).toEqual(['Choice']);
  expect(nth(frames, 0).selection).toEqual([]);
  expect(last(frames).draw).toEqual(nth(frames, 1).draw);
  const altered = await replay(interaction);
  nth(altered, 3).draw[8] = 0;
  nth(altered, 6).events.push('unexpected');
  expect(() => compare(frames, altered)).toThrow(/frame 3.draw/);
});

test('keyed exit drops semantic ownership while retaining the fading row', async () => {
  const frames = await replay(rows);
  compare(frames, await replay(rows));
  expect(nth(frames, 2).boxes.map((box) => box.label)).not.toContain('A');
  const rects = Array.from(nth(frames, 2).draw.keys()).filter(
    (i) => i % DRAW_COMMAND_STRIDE === 0 && nth(frames, 2).draw[i] === DrawOp.Rect,
  );
  expect(nth(frames, 2).draw[nth(rects, 0) + 8]).toBeCloseTo(0.5);
  expect(nth(frames, 2).draw[nth(rects, 1) + 2]).toBeCloseTo(10);
  expect(nth(frames, 4).boxes.map((box) => box.label)).toContain('A');
});
test('touch glide and discrete scrolling both yield to direct input', async () => {
  const frames = await replay(scroll);
  compare(frames, await replay(scroll));

  expect(nth(frames, 3).offset).toBe(50);
  expect(nth(frames, 4).offset).toBeGreaterThan(50);
  expect(nth(frames, 7).offset).toBe(nth(frames, 5).offset);
  expect(nth(frames, 9).offset).toBeGreaterThan(nth(frames, 7).offset);
  expect(nth(frames, 10).offset).toBeCloseTo(nth(frames, 9).offset + 11);
  expect(nth(frames, 11).offset).toBe(nth(frames, 10).offset);
});
