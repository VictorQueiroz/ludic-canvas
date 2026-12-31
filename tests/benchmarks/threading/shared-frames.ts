// The executor's mailbox (executor/mailbox.hpp) over a SharedArrayBuffer. Three
// slots change owner by atomic exchange: one being written, one waiting and one
// being drawn. Neither side ever touches a slot the other owns.
const capacity = 24 * 20000;
const waiting = 0;
const ids = 1;
const lengths = 4;
const headerBytes = 32;
const index = 3;
const fresh = 4;

// In every current browser, but not yet in this project's TypeScript library setting.
type WaitAsync = (array: Int32Array, at: number, value: number) => { value: Promise<string> | string };

export function createSharedFrames() {
  const buffer = new SharedArrayBuffer(headerBytes + 3 * 4 * capacity);
  new Int32Array(buffer, 0, 1)[0] = 2;
  return buffer;
}
const views = (buffer: SharedArrayBuffer) => ({
  header: new Int32Array(buffer, 0, headerBytes / 4),
  slots: [0, 1, 2].map((slot) => new Float32Array(buffer, headerBytes + slot * 4 * capacity, capacity)),
});

export function createPublisher(buffer: SharedArrayBuffer) {
  const { header, slots } = views(buffer);
  let writing = 0;
  return (id: number, commands: Float32Array) => {
    slots[writing]?.set(commands);
    header[ids + writing] = id;
    header[lengths + writing] = commands.length;
    writing = Atomics.exchange(header, waiting, writing | fresh) & index;
    Atomics.notify(header, waiting);
  };
}

/** Calls `draw` with each newest frame. The commands are the drawing side's own until `draw` returns. */
export async function followFrames(
  buffer: SharedArrayBuffer,
  draw: (frame: { id: number; commands: Float32Array }) => void,
) {
  const waitAsync = Reflect.get(Atomics, 'waitAsync') as WaitAsync;
  const { header, slots } = views(buffer);
  let drawing = 1;
  for (;;) {
    for (let seen; !((seen = Atomics.load(header, waiting)) & fresh);) await waitAsync(header, waiting, seen).value;
    drawing = Atomics.exchange(header, waiting, drawing) & index;
    const commands = slots[drawing]?.subarray(0, header[lengths + drawing]);
    if (commands) draw({ id: header[ids + drawing] ?? 0, commands });
  }
}
