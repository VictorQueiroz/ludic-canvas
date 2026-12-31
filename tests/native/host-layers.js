/** @import {} from './host-bridge.d.ts' */
const bridge = globalThis.__ludicNative;
if (bridge.version !== 1 || bridge.drawVersion !== 2 || bridge.surfaceVersion !== 1)
  throw new Error('Unexpected native drawing ABI');
const surface = bridge.createSurface('Ludic layer regression', 200, 100);
// Include a nonzero byte offset and skip presentation until the first reuse.
const frame = new Float32Array(4 * 24).subarray(24);
frame.set([9, 1, 0, 0, 20, 20, 0, 0, 1, 0, 0, 1, 1]);
frame.set([0, 0, 0, 20, 20, 1, 0, 0, 1], 24);
frame[48] = 11;
frame.set([4097, 6, 4, 4, 4, 0, 0], 24 + 11);
const reuse = frame.slice(0, 24);
reuse[0] = 10;
reuse[2] = 20;
/** @param {Float32Array} commands */
function reject(commands) {
  try {
    bridge.submit(surface, commands, [], 0, 0, 0, 2);
  } catch {
    return;
  }
  throw new Error('Invalid draw accepted');
}
bridge.submit(surface, frame, [], 0, 0, 0, 2);
bridge.submit(surface, reuse, [], 200, 100, 0, 2);
reject(frame.subarray(0, 48));
reject(reuse);
bridge.submit(surface, frame, [], 0, 0, 0, 2);
const plain = frame.slice(24, 48);
plain.fill(0, 11);
bridge.submit(surface, plain, [], 200, 100, 0);
reject(reuse);
bridge.destroySurface(surface);
// Terminate the test app before the interactive event loop starts.
throw new Error('expected exit after layer contract passed');
