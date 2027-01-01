import { createLanes, type Options } from '../../src/wasm/lanes/host.ts';

export const now = () => Math.round(performance.now() * 1000);
export const schedule: Options['schedule'] = (callback, delay) => {
  const timer = setTimeout(callback, delay);
  return () => clearTimeout(timer);
};
function check(ok: boolean, what: string) {
  if (!ok) throw new Error(what);
}
function message(op: number, key: number, time?: number) {
  const bytes = new Uint8Array(time === undefined ? 5 : 13);
  const view = new DataView(bytes.buffer);
  bytes[0] = op;
  view.setUint32(1, key, true);
  if (time !== undefined) view.setBigUint64(5, BigInt(time), true);
  return bytes;
}
const echo = message(1, 42);
const error = Uint8Array.of(255);
function* scenarios() {
  yield {
    name: 'echo and errors',
    input: [echo, new Uint8Array(), Uint8Array.of(2), Uint8Array.of(9)],
    expected: [echo.slice(1), error, error, error],
  };
  yield { name: 'burn', input: [message(4, 3)], expected: [message(1, 384054716).slice(1)] };
  const deadline = now() + 150000;
  const remind = (key: number) => message(2, key, deadline);
  const earlier = message(2, 4, deadline - 10000);
  yield {
    name: 'equal deadlines and cancel',
    input: [remind(3), remind(1), remind(2), earlier, message(3, 1)],
    expected: [earlier, remind(3), remind(2)].map((bytes) => bytes.slice(1)),
  };
  yield {
    name: 'full input',
    input: [new Uint8Array(1048576).fill(1)],
    expected: [new Uint8Array(1048575).fill(1)],
    full: true,
  };
  yield { name: 'stop with waiting work', input: [echo], expected: [echo.slice(1)], stop: true };
}

export async function exercise(module: WebAssembly.Module, spawn: Options['spawn'], blocked = false) {
  type Answer = { id: number; bytes: Uint8Array; time: number };
  const answers: Answer[] = [];
  let failure: Error | undefined;
  let signal = () => {};
  const host = createLanes({
    module,
    spawn,
    lanes: spawn ? 2 : 'inline',
    hardware: 4,
    now,
    schedule,
    onMessage(id, bytes, time) {
      answers.push({ id, bytes, time });
      signal();
    },
    onError(error) {
      failure = error;
      signal();
    },
  });
  async function expect(id: number, bytes: Uint8Array, name: string) {
    if (!answers.length && !failure)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(name + ': missing answer')), 5000);
        signal = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    if (failure) throw failure;
    const answer = answers.shift();
    if (
      !answer ||
      answer.id !== id ||
      answer.bytes.length !== bytes.length ||
      !bytes.every((byte, i) => answer.bytes[i] === byte)
    )
      throw new Error(name + ': unexpected answer');
    return answer.time;
  }
  try {
    check(host.start(1) === 0 && !host.post(0, echo), 'unknown kind or id');
    let id = host.start(0);
    check(id > 0, 'start');
    for (const { name, input, expected, full, stop } of scenarios()) {
      if (stop) {
        check(host.post(id, echo), name);
        host.stop(id);
        host.stop(id);
        check(!host.post(id, echo), name);
        const other = host.start(0);
        check(other > id, name);
        id = other;
      }
      for (const bytes of input) {
        const copy = bytes.slice();
        check(host.post(id, copy), name);
        copy.fill(0);
      }
      if (full) check(!host.post(id, echo), name);
      for (const bytes of expected) await expect(id, bytes, name);
    }
    const second = host.start(0);
    check(host.post(second, echo), 'several lanes');
    await expect(second, echo.slice(1), 'several lanes');
    if (blocked) {
      const start = now();
      const deadline = start + 150000;
      const reminder = message(2, 77, deadline);
      check(host.post(id, reminder), 'worker reminder');
      while (now() - start < 500000) {
        /* Keep the caller busy. */
      }
      const end = now();
      const woke = await expect(id, reminder.slice(1), 'worker reminder');
      check(woke >= deadline && woke < end, 'worker did not wake during the block');
    }
    check(!answers.length, 'extra answer');
    check(host.post(id, message(4, 1000000)), 'destruction while busy');
  } finally {
    await host.destroy();
  }
  check(!host.start(0) && !host.post(1, echo), 'destroy');
}
