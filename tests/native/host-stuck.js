/** @import {} from './host-bridge.d.ts' */
const bridge = globalThis.__ludicNative;
const surface = bridge.createSurface('Ludic busy application', 200, 100);
bridge.listen(surface, () => false);
if (!bridge.testQuit) throw new Error('Expected a host with a thread for its application');
bridge.testQuit();
// It never answers, and its user still wants to quit.
for (;;);
