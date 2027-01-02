/** @import {} from './host-bridge.d.ts' */
// Windows that their user closes while nobody listens.
const bridge = globalThis.__ludicNative;
const { testInput } = bridge;
if (!testInput) throw new Error('Expected a host for tests');
/** False if the window is gone. @param {number} surface */
const close = (surface) => testInput(surface, 'close', 0, 0, 0, 0);
/** What an application does that has yet to learn of it. @param {number} surface */
const use = (surface) => {
  const release = 3;
  for (let image = 1; image <= 100; image++) bridge.compositorSend?.(surface, Float64Array.of(release, image));
  bridge.compositorResults?.(surface);
  bridge.compositorRegions?.(surface, new Float64Array(7));
  bridge.compositorFields?.(surface, 1, new Float64Array(4));
  bridge.loadImage(surface, 'default-font.png');
  bridge.size(surface);
};
/** @param {string} title */
const open = (title) => bridge.createSurface(title, 200, 100);

const last = open('Ludic last window');
const early = open('Ludic window without a listener');
const late = open('Ludic window without its listener');
const told = open('Ludic window with a late listener');
bridge.listen(late, () => true);
bridge.listen(late, null);
for (const surface of [early, late, told]) {
  use(surface);
  close(surface);
  // The application is busy, with this script.
  if (close(surface)) throw new Error('The window waits for its application');
  use(surface);
}
let heard = '';
bridge.listen(told, ({ type }) => {
  heard += type;
  return true;
});
setTimeout(() => {
  if (heard !== 'close') throw new Error(`The late listener heard: ${heard}`);
  const { surfaces } = bridge.inspectNative();
  if (surfaces !== 1) throw new Error(`Surfaces without a window: ${surfaces - 1}`);
  console.log('Closed windows passed.');
  // Without a last window the application ends.
  close(last);
}, 0);
