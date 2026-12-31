import { expect, it, vi } from 'vitest';
import {
  CommandRenderer,
  RecordingRenderer,
  RetainedLayerDecoder,
  DRAW_COMMAND_STRIDE as stride,
  DRAW_COMMAND_VERSION,
  DrawOp,
  type DrawFrame,
  type LayerProperties,
} from '../src/core.ts';
import { nativeCommands } from '../src/platform/native-commands.ts';
import { present } from '../src/present.ts';
import { capable, nth } from './support/narrow.ts';

const uv = [0, 0, 1, 1] as const,
  white = [1, 1, 1, 1] as const;
const texture = (handle: number) => ({ handle, width: 8, height: 8, bytes: 256 });
const a = texture(1),
  b = texture(2);
const box: LayerProperties = {
  x: 1,
  y: 2,
  w: 30,
  h: 40,
  anchorX: 0.5,
  anchorY: 0.4,
  opacity: 0.75,
  translateX: 7,
  translateY: 8,
  scaleX: 1,
  scaleY: 2,
  rotation: 0.25,
  cornerRadius: 3,
  clip: true,
};
const ops = (frame: DrawFrame) => [...frame.commands.filter((_, i) => i % stride === 0)];
function scene(renderer: CommandRenderer, outer = box, inner = box, image = a) {
  const r = capable(renderer, 'openLayer', 'closeLayer');
  r.openLayer(1, outer);
  r.openLayer(2, inner);
  r.image(image, 0, 0, 5, 6, uv, white);
  r.closeLayer();
  r.rect(1, 2, 3, 4, white);
  return r.closeLayer();
}

it('negotiates only explicit v2 hosts and preserves v1 calls and defaults', () => {
  expect(DRAW_COMMAND_VERSION).toBe(1);
  expect(new RecordingRenderer().openLayer).toBeUndefined();
  for (const drawVersion of [undefined, 1, 2, 3]) {
    const submit = vi.fn();
    const r = nativeCommands({ drawVersion, submit }, 21);
    r.begin(30, 40, 1);
    if (drawVersion === 2) scene(r);
    else expect(r.openLayer).toBeUndefined();
    r.end();
    expect(submit.mock.calls[0]).toHaveLength(drawVersion === 2 ? 7 : 6);
    expect(nth(submit.mock.calls, 0)[6]).toBe(drawVersion === 2 ? 2 : undefined);
    r.dispose();
  }
});

it('retains nested content independently of placement and compares texture identity, not indices', () => {
  const r = new RecordingRenderer({ version: 2 }),
    decoder = new RetainedLayerDecoder();
  r.begin(40, 50, 0);
  r.image(b, 0, 0, 8, 8, uv, white);
  expect(scene(r)).toBe(false);
  r.end();
  expect(r.frame.version).toBe(2);
  expect(ops(r.frame)).toEqual([3, 9, 9, 3, 11, 0, 11]);
  const initial = decoder.decode(r.frame);
  expect([...initial.commands.slice(stride + 1, stride + 16)]).toEqual(
    [1, 1, 2, 30, 40, 0.5, 0.4, 0.75, 7, 8, 1, 2, 0.25, 3, 1].map(Math.fround),
  );
  initial.commands.fill(-3);
  r.begin(40, 50, 1);
  expect(scene(r, { ...box, x: 10 })).toBe(true);
  r.end();
  expect(ops(r.frame)).toEqual([10]);
  const next = decoder.decode(r.frame);
  expect(ops(next)).toEqual([9, 9, 3, 11, 0, 11]);
  expect(next.commands[2]).toBe(10);
  expect(next.resources[nth(next.commands, 2 * stride + 13)]).toBe(a);
  r.begin(40, 50, 2);
  expect(scene(r, box, { ...box, y: 4 })).toBe(false);
  r.end();
  expect(ops(r.frame)).toEqual([9, 10, 0, 11]);
  expect(decoder.decode(r.frame).commands[stride + 3]).toBe(4);
  r.begin(40, 50, 3);
  const replacement = texture(1);
  expect(scene(r, box, box, replacement)).toBe(false);
  r.end();
  expect(ops(r.frame)).toEqual([9, 9, 3, 11, 0, 11]);
  expect(decoder.decode(r.frame).resources[0]).toBe(replacement);
});

it('preserves a full replay source after repeated compact submissions', () => {
  const r = new RecordingRenderer({ version: 2 }),
    decoder = new RetainedLayerDecoder();
  r.begin(20, 20, 0);
  scene(r);
  const end = r.recording.position;
  r.end();
  const complete = decoder.decode(r.frame);
  for (let n = 1; n <= 3; n++) {
    r.begin(20, 20, n);
    expect(r.recording.replayMoved(0, end, 1, 2)).toBe(false);
    expect(r.recording.replay(0, stride)).toBe(false);
    expect(r.recording.replay(end - stride, end)).toBe(false);
    expect(r.recording.position).toBe(0);
    expect(r.recording.replay(0, end)).toBe(true);
    expect(r.recording.replay(0, end)).toBe(false);
    expect(r.recording.position).toBe(end);
    r.end();
    expect(r.submittedQuads).toBe(2);
    expect(ops(r.frame)).toEqual([10]);
    expect(decoder.decode(r.frame).commands).toEqual(complete.commands);
  }
  r.begin(20, 20, 4);
  expect(r.recording.replay(stride, 4 * stride)).toBe(true);
  r.end();
  expect(ops(r.frame)).toEqual([10]);
  expect(ops(decoder.decode(r.frame))).toEqual([9, 3, 11]);
});

it('evicts missing children and rejects reuse after a gap, reset, or protocol change', () => {
  const r = new RecordingRenderer({ version: 2 }),
    decoder = new RetainedLayerDecoder();
  r.begin(10, 10, 0);
  scene(r);
  r.end();
  const first = r.frame;
  decoder.decode(first);
  r.begin(10, 10, 1);
  scene(r);
  r.end();
  const reference = r.frame;
  decoder.decode(reference);
  r.begin(10, 10, 2);
  r.end();
  decoder.decode(r.frame);
  expect(() => decoder.decode(reference)).toThrow(/Unknown retained/);
  r.begin(10, 10, 3);
  scene(r);
  r.end();
  expect(ops(r.frame)).toEqual([9, 9, 3, 11, 0, 11]);
  decoder.decode(first);
  decoder.clear();
  expect(() => decoder.decode(reference)).toThrow(/Unknown retained/);
  decoder.decode(first);
  decoder.decode(new RecordingRenderer().frame);
  expect(() => decoder.decode(reference)).toThrow(/Unknown retained/);
  expect(() => new RetainedLayerDecoder().decode(reference)).toThrow(/Unknown retained/);
});

it('restores full output after refused submissions and unclosed layers', () => {
  const decoder = new RetainedLayerDecoder();
  const seen: number[][] = [];
  const r = capable(
    new CommandRenderer(
      (frame) => {
        seen.push(ops(frame));
        if (frame.time === 1) throw new Error('no surface');
        decoder.decode(frame);
      },
      { version: 2 },
    ),
    'openLayer',
  );
  r.begin(10, 10, 0);
  scene(r);
  r.end();
  r.begin(10, 10, 1);
  scene(r);
  const generation = r.recording.frame;
  expect(() => r.end()).toThrow('no surface');
  r.begin(10, 10, 2);
  expect(r.recording.frame).toBeGreaterThan(generation + 1);
  expect(r.recording.replay(0, stride)).toBe(false);
  scene(r);
  r.end();
  r.begin(10, 10, 3);
  r.openLayer(1, box);
  expect(() => r.end()).toThrow(/left open/);
  r.begin(10, 10, 4);
  scene(r);
  r.end();
  expect(seen).toEqual([[9, 9, 3, 11, 0, 11], [10], [9, 9, 3, 11, 0, 11], [9, 9, 3, 11, 0, 11]]);
  r.dispose();
  expect(() => r.openLayer(1, box)).toThrow(/outside/);
});

it('checks identifiers, balance, finite placement and empty omissions without poisoning the next layer', () => {
  const r = capable(new RecordingRenderer({ version: 2 }), 'closeLayer', 'openLayer');
  r.begin(10, 10, 0);
  expect(() => r.closeLayer()).toThrow(/No layer/);
  for (const id of [0, -1, 2.3, 2 ** 24]) expect(() => r.openLayer(id, box)).toThrow(/id/);
  expect(() => r.openLayer(1, { ...box, rotation: 1e80 })).toThrow(/finite/);
  r.openLayer(1, box);
  r.closeLayer(true);
  expect(r.recording.position).toBe(0);
  r.openLayer(1, box);
  expect(() => r.openLayer(1, box)).toThrow(/Duplicate/);
  r.closeLayer();
  r.end();
  expect(ops(r.frame)).toEqual([9, 11]);
  expect(r.submittedQuads).toBe(0);
});

it('rejects invalid streams atomically, including duplicate implicit descendants', () => {
  const r = new RecordingRenderer({ version: 2 }),
    decoder = new RetainedLayerDecoder();
  r.begin(10, 10, 0);
  scene(r);
  r.end();
  const first = r.frame;
  const bad = (offset: number, value: number) => {
    const commands = first.commands.slice();
    commands[offset] = value;
    return { ...first, commands };
  };
  for (const frame of [
    { ...first, version: 1 as const },
    { ...first, commands: first.commands.slice(1) },
    { ...first, commands: first.commands.slice(0, -stride) },
    { ...first, resources: [] },
    bad(0, DrawOp.LayerClose),
    bad(0, 13),
    bad(0, 7.25),
    bad(1, 0),
    bad(2, Infinity),
    bad(15, 3),
    bad(stride + 1, 1),
  ])
    expect(() => decoder.decode(frame)).toThrow();
  decoder.decode(first);
  r.begin(10, 10, 1);
  scene(r);
  r.end();
  const duplicate = new Float32Array(2 * stride);
  duplicate.set(r.frame.commands);
  duplicate.set(r.frame.commands, stride);
  duplicate[stride + 1] = 2;
  expect(() => decoder.decode({ ...r.frame, commands: duplicate })).toThrow(/Duplicate/);
  expect(() => decoder.decode(r.frame)).toThrow(/Unknown retained/);
});

it('keeps local clips and independent references around changed content', () => {
  const decoder = new RetainedLayerDecoder(),
    r = capable(new RecordingRenderer({ version: 2 }), 'openLayer', 'closeLayer');
  for (let n = 0; n < 3; n++) {
    r.begin(10, 10, n);
    for (const id of [1, 2, 3]) {
      r.openLayer(id, box);
      r.setClip([1, 2, 3, 4]);
      r.rect(id === 2 ? n : 0, 2, 3, 4, white);
      r.closeLayer();
    }
    r.end();
    if (n) expect(ops(r.frame)).toEqual([10, 9, 7, 0, 11, 10]);
    const full = decoder.decode(r.frame);
    expect(ops(full)).toEqual([9, 7, 0, 11, 9, 7, 0, 11, 9, 7, 0, 11]);
    expect(full.commands[6 * stride + 1]).toBe(n);
  }
});

it('handles deep nesting iteratively and detects changes at the innermost level', () => {
  const r = capable(new RecordingRenderer({ version: 2 }), 'openLayer', 'closeLayer'),
    decoder = new RetainedLayerDecoder();
  const depth = 6000;
  for (const time of [0, 1, 2]) {
    r.begin(10, 10, time);
    for (let id = 1; id <= depth; id++) r.openLayer(id, box);
    r.rect(time === 2 ? 1 : 0, 1, 2, 3, white);
    for (let id = depth; id > 0; id--) r.closeLayer();
    r.end();
    const size = (2 * depth + 1) * stride;
    expect(r.frame.commands.length).toBe(time === 1 ? stride : size);
    expect(decoder.decode(r.frame).commands.length).toBe(size);
  }
});

it('only decodes versioned text fragments on draw version 2', () => {
  const r = capable(new RecordingRenderer({ version: 2, textSpans: true }), 'textFragment');
  r.begin(80, 80, 0);
  r.textFragment(37, 0, 4, 9, 2, white, white);
  r.end();
  const decoder = new RetainedLayerDecoder();
  expect([...decoder.decode(r.frame).commands.slice(13, 15)]).toEqual([2, 1]);
  expect(() => decoder.decode({ ...r.frame, version: 1 })).toThrow(/fragment/);
  for (const [format, index] of [
    [3, 1],
    [0, 1],
    [2, 0],
    [2, 1.5],
  ] as const) {
    r.frame.commands.set([format, index], 13);
    expect(() => decoder.decode(r.frame)).toThrow(/fragment/);
  }
});

it('keeps native text IDs distinct from texture indices when decoding reused layers', () => {
  const r = capable(new RecordingRenderer({ version: 2 }), 'openLayer', 'closeLayer');
  const decoder = new RetainedLayerDecoder();
  for (const time of [0, 1]) {
    r.begin(80, 80, time);
    r.openLayer(1, { ...box, x: time });
    r.textRun(37, 4, 9, 2, white, white);
    r.closeLayer();
    r.end();
    if (time) expect(ops(r.frame)).toEqual([DrawOp.LayerReuse]);
    const frame = decoder.decode(r.frame);
    expect([...frame.commands.slice(stride, stride + 5)]).toEqual([DrawOp.TextRun, 37, 4, 9, 2]);
    expect(frame.resources).toHaveLength(0);
  }
});

it('retains loop signatures through replay, but not through rejected or absent layers', () => {
  const submit = vi.fn();
  const r = capable(
    new CommandRenderer(submit, { version: 2, motion: true, decorations: true }),
    'beginLoop',
    'closeLayer',
  );
  const start = vi.fn(() => ({ layer: 1, property: 'opacity' as const, target: 1 }));
  function frame(time: number) {
    r.begin(30, 40, time);
    r.beginLoop(1, box, 'fixed', start);
    r.rect(1, 2, 3, 4, white);
    r.closeLayer();
    r.end();
  }
  frame(0);
  const end = r.recording.position;
  r.begin(30, 40, 1);
  expect(r.recording.replay(0, end)).toBe(true);
  r.end();
  submit.mockImplementationOnce(() => {
    throw new Error('rejected');
  });
  expect(() => frame(2)).toThrow('rejected');
  expect(start).toHaveBeenCalledTimes(1);
  frame(3);
  expect(start).toHaveBeenCalledTimes(2);
  r.begin(30, 40, 4);
  r.end();
  frame(5);
  expect(start).toHaveBeenCalledTimes(3);
  r.dispose();
});

it('sends unchanged layers from buffers it already has, whether they are copied or painted again', () => {
  const buffers = new Set<ArrayBufferLike>();
  const sent: number[][] = [];
  const renderer = new CommandRenderer(
    (frame) => {
      buffers.add(frame.commands.buffer);
      sent.push(ops(frame));
    },
    { version: 2 },
  );
  for (let i = 0; i < 20; i++) {
    renderer.begin(30, 40, i);
    const recording = present(renderer.recording, 'recording');
    if (i % 3 === 0) scene(renderer);
    else expect(recording.replay(0, 6 * stride)).toBe(true);
    renderer.rect(i, 0, 1, 1, white);
    renderer.end();
  }
  expect(sent[0]).toHaveLength(7);
  for (const frame of sent.slice(1)) expect(frame).toEqual([DrawOp.LayerReuse, DrawOp.Rect]);
  expect(buffers.size).toBe(2);
});
