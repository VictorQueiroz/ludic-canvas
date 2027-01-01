/** @import {} from './host-bridge.d.ts' */
const bridge = globalThis.__ludicNative;
const surface = bridge.createSurface('Ludic busy application', 200, 100);
bridge.listen(surface, ({ type }) => {
  // It does not answer its window's end either.
  while (type === 'close');
  return false;
});
const quit = bridge.testQuit;
if (!quit) throw new Error('Expected a host with a thread for its application');
// A start that is interrupted would end the application without a close event.
setTimeout(() => {
  quit();
  // It never answers, and its user still wants to quit.
  for (;;);
}, 0);
