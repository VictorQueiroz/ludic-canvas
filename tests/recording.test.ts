import { it, expect } from 'vitest';
import { CommandRenderer, RecordingRenderer, DRAW_COMMAND_STRIDE as stride } from '../src/core.ts';
import type { Font } from '../src/gfx/font.ts';

const white = [1, 1, 1, 1] as const;
const uv = [0, 0, 1, 1] as const;
const texture = (handle: number) => ({ handle, width: 8, height: 8, bytes: 256 });
const a = texture(1),
  b = texture(2);

it('reuses ranges across frames with different resource order and no stale indices', () => {
  const r = new RecordingRenderer();
  const log = r.recording;
  r.begin(10, 10, 0);
  r.image(a, 0, 0, 2, 2, uv, white);
  const start = log.position;
  r.image(b, 1, 1, 2, 2, uv, white);
  r.glyph({ texture: a } as Font, 2, 3, 4, 5, uv, white, 4);
  const end = log.position;
  const frame = log.frame;
  r.end();
  expect(log.replay(start, end)).toBe(false);
  r.begin(10, 10, 1);
  expect(log.frame).toBe(frame + 1);
  expect(log.replay(start, end)).toBe(true);
  r.end();
  expect(r.frame.resources).toEqual([b, a]);
  expect(r.frame.commands[13]).toBe(0);
  expect(r.frame.commands[stride + 13]).toBe(1);
  r.begin(10, 10, 2);
  expect(log.replay(stride, 2 * stride)).toBe(true);
  r.end();
  expect(r.frame.resources).toEqual([a]);
  expect(r.frame.commands[13]).toBe(0);
  r.dispose();
  expect(log.replay(0, stride)).toBe(false);
});

it('moves both line ends and nested clips but leaves the enclosing clip fixed', () => {
  const r = new RecordingRenderer();
  const fixed: [number, number, number, number] = [1.2, 2.5, 4, 5];
  r.begin(10, 10, 0);
  r.setClip(fixed);
  r.setClip([2, 3, 1, 1]);
  r.line(1, 2, 3, 4, 1, white);
  r.setClip(undefined);
  const end = r.recording.position;
  r.end();
  r.begin(10, 10, 1);
  expect(r.recording.replayMoved(0, end, 10, -2, fixed)).toBe(true);
  r.end();
  const data = r.frame.commands;
  expect([...data.slice(2, 6)]).toEqual(fixed.map(Math.fround));
  expect([...data.slice(stride + 2, stride + 6)]).toEqual([12, 1, 1, 1]);
  expect([...data.slice(2 * stride + 1, 2 * stride + 5)]).toEqual([11, 0, 13, 2]);
  expect([...data.slice(3 * stride + 1, 3 * stride + 6)]).toEqual([0, 0, 0, 0, 0]);
  expect(r.submittedQuads).toBe(1);
  r.dispose();
});

it('rejects stale, malformed and partial ranges without writes and grows for a full replay', () => {
  const r = new RecordingRenderer();
  r.begin(10, 10, 0);
  for (let i = 0; i < 700; i++) r.rect(i, 1, 2, 3, white);
  const end = r.recording.position;
  r.end();
  r.begin(10, 10, 1);
  for (const [start, stop] of [
    [-stride, stride],
    [stride, 0],
    [0, 1],
    [0, NaN],
    [1, end],
    [0, end + stride],
  ] as const)
    expect(r.recording.replay(start, stop)).toBe(false);
  expect(r.recording.replayMoved(0, end, NaN, 0)).toBe(false);
  expect(r.recording.position).toBe(0);
  expect(r.recording.replay(0, end)).toBe(true);
  expect(r.recording.replayMoved(0, end, 1, 2)).toBe(true);
  r.end();
  expect(r.submittedQuads).toBe(1400);
  expect(r.frame.commands[1399 * stride + 1]).toBe(700);
  r.begin(10, 10, 2);
  r.end();
  r.begin(10, 10, 3);
  expect(r.recording.replay(0, stride)).toBe(false);
  r.end();
  r.dispose();
});

it('does not offer a failed submission as a replay source', () => {
  const r = new CommandRenderer(() => {
    throw new Error('lost');
  });
  r.begin(10, 10, 0);
  r.rect(0, 0, 1, 1, white);
  const frame = r.recording.frame;
  expect(() => r.end()).toThrow('lost');
  r.begin(10, 10, 1);
  expect(r.recording.frame).toBeGreaterThan(frame + 1);
  expect(r.recording.replay(0, stride)).toBe(false);
  r.dispose();
});

it('moves text-run origins without shifting the host ID, style, or remapped image slot', () => {
  const renderer = new RecordingRenderer();
  const emphasis = [0.25, 0.5, 0.75, 1] as const;
  renderer.begin(200, 100, 0);
  renderer.image(a, 0, 0, 2, 2, uv, white);
  const start = renderer.recording.position;
  renderer.textRun(71, 13.5, 2.25, 2, white, emphasis);
  renderer.image(b, 1, 2, 2, 2, uv, white);
  const end = renderer.recording.position;
  renderer.end();

  renderer.begin(200, 100, 1);
  expect(renderer.recording.replayMoved(start, end, 4, -1)).toBe(true);
  renderer.end();
  const { commands, resources } = renderer.frame;
  expect([...commands.slice(1, 13)]).toEqual([71, 17.5, 1.25, 2, ...white, ...emphasis]);
  expect([...commands.slice(stride + 1, stride + 3)]).toEqual([5, 1]);
  expect(commands[stride + 13]).toBe(0);
  expect(resources).toEqual([b]);
  expect(renderer.submittedQuads).toBe(2);

  renderer.begin(200, 100, 2);
  expect(renderer.recording.replay(0, stride)).toBe(true);
  renderer.end();
  expect(renderer.frame.commands).toEqual(commands.slice(0, stride));
  expect(renderer.frame.resources).toEqual([]);
  renderer.dispose();
});

it('replays only emitted batch rectangles after growth and remaps neighboring textures', () => {
  const r = new RecordingRenderer();
  const count = 300;
  const ones = new Uint8Array(count).fill(1);
  const indices = new Uint8Array(count);
  indices[1] = 1; // Missing color.
  r.begin(400, 10, 0);
  r.image(a, 0, 0, 1, 1, uv, white);
  const start = r.recording.position;
  r.rects({
    x: Array.from({ length: count }, (_, i) => i),
    y: ones,
    width: ones,
    height: ones,
    colors: [white],
    colorIndex: indices,
    count,
    originX: 5,
    originY: 6,
    scale: 1,
    right: count - 1, // Cull the last rectangle.
    bottom: 10,
    radius: 0,
  });
  expect(r.recording.position).toBe(start + (count - 2) * stride);
  r.image(b, 0, 0, 1, 1, uv, white);
  const end = r.recording.position;
  r.end();
  r.begin(400, 10, 1);
  expect(r.recording.replayMoved(start, end, 2, -1)).toBe(true);
  r.end();
  expect(r.frame.resources).toEqual([b]);
  expect(r.submittedQuads).toBe(count - 1);
  expect(r.frame.commands.length).toBe(end - start);
  expect([...r.frame.commands.slice(1, 5)]).toEqual([7, 6, 1, 1]);
  expect(r.frame.commands[stride + 1]).toBe(9);
  expect(r.frame.commands[(count - 3) * stride + 1]).toBe(count + 5);
  expect(r.frame.commands[(count - 2) * stride + 13]).toBe(0);
  r.dispose();
});
