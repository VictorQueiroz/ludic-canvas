// The package as an application uses it, with the prototype's scene: `?worker` opts in to the compositor.
import { createUI } from '../../../../src/index.ts';
import { present } from '../../../../src/present.ts';
import { createScene } from '../compositor/scene.tsx';

const canvas = present(document.querySelector('canvas'), 'canvas');
// The measurement's finger is not one that the browser knows.
Object.assign(canvas, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => true });
const frames: number[] = [];
const request = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (callback) =>
  request((time) => {
    const start = performance.now();
    callback(time);
    frames.push(performance.now() - start);
  });

const scene = createScene(false);
const began = performance.now();
const root = await createUI({
  canvas,
  clearColor: '#0d141d',
  renderer: 'webgl2',
  scrollMode: 'canvas',
  reducedMotion: false,
  compositor: location.search === '?worker',
});
root.render(<scene.App />);
await new Promise((done) => request(() => request(done)));
const startup = performance.now() - began;

const spin = (ms: number) => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};
const bench = {
  startup,
  info: root.rendererInfo,
  /** The page's work in each frame, in milliseconds. */
  frames,
  offset: () => scene.handle.getSnapshot().offset,
  /** A finger leaves the list at 4000 pixels a second while the cards start to spring. */
  start() {
    const now = performance.now() - 64;
    const send = (type: string, step: number) => {
      const event = new PointerEvent(type, {
        ...{ pointerId: 5, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true },
        ...{ clientX: 200, clientY: 600 - step * 64, button: 0, buttons: type === 'pointerup' ? 0 : 1 },
      });
      Object.defineProperty(event, 'timeStamp', { value: now + step * 16 });
      canvas.dispatchEvent(event);
    };
    send('pointerdown', 0);
    for (let step = 1; step <= 4; step++) send('pointermove', step);
    send('pointerup', 4);
    frames.length = 0;
    scene.update({ open: !scene.read().open });
  },
  load(after: number, ms: number, every?: number) {
    const end = performance.now() + 2000;
    const work = () => {
      if (performance.now() > end) return;
      spin(ms);
      if (every) setTimeout(work, every - ms);
    };
    setTimeout(work, after);
  },
};
declare global {
  interface Window {
    bench: typeof bench;
  }
}
window.bench = bench;
