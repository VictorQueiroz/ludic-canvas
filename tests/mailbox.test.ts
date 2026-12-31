import { it, expect } from 'vitest';
import { mailboxProbe } from './support/mailbox-probe.ts';
import { RecordingRenderer } from '../src/platform/commands.ts';
import { SnapshotMailbox } from '../src/runtime/engine/mailbox.ts';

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
  const active = queue.take()!;
  submit(2);
  expect(submit(3)).toBe(false);
  expect(queue.close().map((v) => v[0])).toEqual([1, 2]);
  expect(queue.close()).toEqual([]);
  expect(queue.acknowledge(active.serial)).toBe(false);
  expect(released).toBe(2);
});
