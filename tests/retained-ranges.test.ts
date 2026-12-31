import { it, expect, vi } from 'vitest';
import { RecordingRenderer } from '../src/platform/commands.ts';
import { RangeReader, RangeWriter } from '../src/runtime/engine/ranges.ts';
import { Draw, Range } from '../src/runtime/engine/wire.ts';

const texture = { width: 8, height: 8, bytes: 256, handle: 'icon' };
const send = new Map([[texture, 1]]),
  receive = new Map([[1, texture]]);
function fixture() {
  const renderer = new RecordingRenderer();
  const writer = new RangeWriter(1),
    reader = new RangeReader(1);
  function packet(color: number, epoch = 1) {
    renderer.begin(120, 40, color);
    renderer.setClip([0, 0, 120, 40]);
    renderer.rect(40, 0, 40, 40, [color, 0, 0, 1]);
    renderer.image(texture, 80, 0, 40, 40, [0, 0, 1, 1], [1, 1, 1, 1]);
    renderer.end();
    return writer.stage(renderer.frame, epoch, send);
  }
  function accept(bytes: Uint8Array) {
    const serial = reader.accept(bytes, receive, (frame) => {
      expect(frame.commands).toEqual(renderer.frame.commands);
      expect(frame.resources[0]).toBe(texture);
      frame.commands.fill(0);
    });
    expect(writer.acknowledge(serial)).toBe(true);
  }
  return { writer, reader, packet, accept };
}
it('replaces a pending frame without depending on its ranges', () => {
  const { packet, accept, writer } = fixture();
  const first = packet(0);
  accept(first);
  packet(1);
  const third = packet(0.25);
  expect(writer.acknowledge(2)).toBe(false);
  const view = new DataView(third.buffer);
  expect(Draw.base(view, 0)).toBe(1);
  expect(Draw.runs(view, 0)).toBe(3);
  expect(Range.reference(view, Draw.size + 4)).toBe(1);
  expect(third.byteLength).toBeLessThan(first.byteLength);
  accept(third);
  const changed = packet(0.25, 2);
  expect(Draw.base(new DataView(changed.buffer), 0)).toBe(0);
  accept(changed);
});
it('rejects stale, interrupted and unresolvable packets before presentation and recovers', () => {
  const { packet, accept, reader, writer } = fixture();
  const first = packet(0);
  accept(first);
  const present = vi.fn();
  const next = packet(1);
  expect(() => new RangeReader(2).accept(next, receive, present)).toThrow();
  expect(() => new RangeReader(1).accept(next, receive, present)).toThrow();
  expect(() => reader.accept(first, receive, present)).toThrow();
  expect(() => reader.accept(next.slice(0, -1), receive, present)).toThrow();
  expect(() => reader.accept(next, new Map(), present)).toThrow();
  expect(present).not.toHaveBeenCalled();
  writer.recover();
  const full = packet(0.3);
  expect(() =>
    reader.accept(full, receive, () => {
      throw new Error('interrupted');
    }),
  ).toThrow('interrupted');
  writer.recover();
  accept(packet(0.3));
  const reusable = packet(0.3);
  expect(Draw.base(new DataView(reusable.buffer), 0)).not.toBe(0);
  accept(reusable);
});
it('never publishes a partial recording closed during unwinding', () => {
  const { writer, packet, accept } = fixture();
  accept(packet(1));
  const renderer = new RecordingRenderer();
  const submit = vi.fn<(recorded: unknown) => void>();
  expect(() =>
    submit(
      writer.record(
        () => {
          renderer.begin(20, 10, 0);
          try {
            renderer.rect(0, 0, 10, 10, [1, 0, 0, 1]);
            throw new Error('interrupted');
          } finally {
            renderer.end();
          }
        },
        1,
        send,
      ),
    ),
  ).toThrow('interrupted');
  expect(submit).not.toHaveBeenCalled();
  const retry = packet(1);
  expect(Draw.base(new DataView(retry.buffer), 0)).toBe(0);
  accept(retry);
});
