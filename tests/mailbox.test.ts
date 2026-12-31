import { it, expect } from 'vitest';
import { mailboxProbe } from './support/mailbox-probe.ts';
import { RecordingRenderer } from '../src/platform/commands.ts';
import { SnapshotMailbox } from '../src/runtime/engine/mailbox.ts';
import { present } from '../src/present.ts';

it('preserves ordered records and leases through replacement and retry', () => {
  for (let seed = 0; seed < 16; seed++) {
    const result = mailboxProbe(seed);
    expect(result.peak).toBe(3);
    expect(result.retries).toBeGreaterThan(0);
  }
});
it('returns outstanding transactions once after stopping the consumer', () => {
  const queue = new SnapshotMailbox(1, 2);
  const renderer = new RecordingRenderer();
  renderer.begin(5, 5, 0);
  renderer.end();
  let released = 0;
  const submit = (id: number) =>
    queue.offer(
      renderer.frame,
      1,
      {
        tokens: new Map(),
        release() {
          released++;
        },
      },
      new Uint8Array([id]),
    );
  submit(1);
  const active = present(queue.take(), 'take()');
  submit(2);
  expect(submit(3)).toBe(false);
  expect(queue.close().map((v) => v[0])).toEqual([1, 2]);
  expect(queue.close()).toEqual([]);
  expect(queue.acknowledge(active.serial)).toBe(false);
  expect(released).toBe(2);
});

it('returns active and pending records on a cleanup failure without retrying release', () => {
  const queue = new SnapshotMailbox(1, 2);
  const renderer = new RecordingRenderer();
  renderer.begin(5, 5, 0);
  renderer.end();
  const released: number[] = [];
  for (const id of [1, 2]) {
    queue.offer(
      renderer.frame,
      1,
      {
        tokens: new Map(),
        release() {
          released.push(id);
          throw new Error('lost');
        },
      },
      new Uint8Array([id]),
    );
    if (id === 1) queue.take();
  }
  expect(() => queue.close()).toThrowError(
    expect.objectContaining({
      ordered: [new Uint8Array([1]), new Uint8Array([2])],
      errors: [expect.any(Error), expect.any(Error)],
    }),
  );
  expect(queue.close()).toEqual([]);
  expect(released.sort()).toEqual([1, 2]);
});

it('distinguishes impossible offers from accepted offers with a cleanup error', () => {
  const queue = new SnapshotMailbox(1, 2);
  const renderer = new RecordingRenderer();
  renderer.begin(5, 5, 0);
  renderer.end();
  const fail = {
    tokens: new Map(),
    release() {
      throw new Error('cleanup');
    },
  };
  let released = 0;
  const next = {
    tokens: new Map(),
    release() {
      released++;
    },
  };
  expect(() => queue.offer(renderer.frame, 1, next, new Uint8Array(3))).toThrow(RangeError);
  expect(queue.offer(renderer.frame, 1, fail, new Uint8Array([1]))).toBe(true);
  expect(() => queue.offer(renderer.frame, 1, next, new Uint8Array([2]))).toThrowError(
    expect.objectContaining({ accepted: true }),
  );
  expect(present(queue.take(), 'take()').ordered.map((r) => r[0])).toEqual([1, 2]);
  queue.close();
  expect(released).toBe(1);
});
