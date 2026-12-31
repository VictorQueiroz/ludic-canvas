import { RecordingRenderer } from '../../src/platform/commands.ts';
import { SnapshotMailbox } from '../../src/runtime/engine/mailbox.ts';
import { RangeReader } from '../../src/runtime/engine/ranges.ts';
import { Draw } from '../../src/runtime/engine/wire.ts';

export function mailboxProbe(seed: number) {
  const queue = new SnapshotMailbox(11, 32),
    reader = new RangeReader(11),
    renderer = new RecordingRenderer();
  let live = 0,
    peak = 0,
    ack = 0,
    delivered = 0,
    replaced = 0,
    retries = 0,
    full = 0;
  let active: ReturnType<typeof queue.take>;
  function check(value: unknown) {
    if (!value) throw new Error('Mailbox invariant failed: ' + seed + ' after ' + delivered);
  }
  function send(i: number) {
    renderer.begin(80, 40, i);
    renderer.setClip([0, 0, 80, 40]);
    renderer.rect(10, 0, 20, 10, [i % 2, 0, 0, 1]);
    renderer.end();
    const record = new Uint8Array([i & 255]);
    let held = true;
    const lease = {
      tokens: new Map(),
      release() {
        check(held);
        held = false;
        live--;
      },
    };
    const previous = queue.depth;
    if (!queue.offer(renderer.frame, Math.floor(i / 80), lease, record)) return false;
    if (queue.depth === previous) replaced++;
    record.fill(0);
    renderer.frame.commands.fill(0);
    peak = Math.max(peak, ++live);
    check(live <= 3 && queue.depth <= 2 && queue.orderedBytes <= 32);
    return true;
  }
  function finish(reject = false) {
    active ??= queue.take();
    if (!active) return;
    const { bytes, serial, ordered } = active;
    check(!queue.take() && !queue.acknowledge(serial - 1));
    const view = new DataView(bytes.buffer),
      base = Draw.base(view, 0);
    check(!base || base === ack);
    if (!base) full++;
    if (reject) {
      retries++;
      for (const item of ordered) item.fill(0);
      reader.clear();
      check(queue.acknowledge(serial, false));
      ack = 0;
    } else {
      for (const item of ordered) check(item[0] === (++delivered & 255));
      reader.accept(bytes, new Map(), (frame) =>
        check(frame.time === delivered && frame.commands.some((v) => v !== 0)),
      );
      check(queue.acknowledge(serial) && !queue.acknowledge(serial));
      ack = serial;
    }
    active = undefined;
  }
  send(1);
  finish();
  send(2);
  send(3);
  active = queue.take();
  check(active && Draw.base(new DataView(active.bytes.buffer), 0) === 1);
  for (let i = 4; i <= 1024; i++) {
    while (!send(i)) finish();
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    if (seed % 7 === 0) active ??= queue.take();
    if (seed % 13 === 0) finish(seed % 5 === 0);
  }
  while (queue.depth) finish();
  check(!queue.close().length && !live && delivered === 1024);
  return { delivered, replaced, peak, full, retries };
}
