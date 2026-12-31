import { createMotionCompositor, type MotionScene } from 'ludic-canvas';

const scene: MotionScene = {
  width: 120,
  height: 60,
  layers: [{ id: 1, x: 20, y: 30, width: 20, height: 20, cornerRadius: 5, background: '#ff0000' }],
  timeline: {
    type: 'step',
    tracks: [
      {
        layer: 1,
        property: 'translateX',
        from: 0,
        to: 40,
        units: { length: 2 },
        spec: { type: 'timing', duration: 400, curve: 'linear' },
      },
      {
        layer: 1,
        property: 'opacity',
        from: 0.5,
        to: 0.5,
        units: { alpha: 2 },
        spec: { type: 'timing', duration: 400 },
      },
      {
        layer: 1,
        property: 'background',
        from: [1, 0, 0, 1],
        to: [0, 0, 1, 1],
        spec: { type: 'timing', duration: 400, curve: 'linear' },
      },
    ],
  },
};
const canvas = document.querySelector('canvas')!;
const owned = location.search === '?owned';
if (owned) canvas.remove();
const player = createMotionCompositor(owned ? { container: document.body } : canvas, scene, {
  recoverCanvas(previous) {
    const fresh = previous.cloneNode(false) as HTMLCanvasElement;
    previous.replaceWith(fresh);
    return fresh;
  },
  autoplay: false,
  onError(error) {
    throw error;
  },
});
player.seek(200);
Object.assign(window, { player });

// Keep the document alive across lifetimes so navigation cannot mask leaks.
Object.assign(window, {
  mountOwned() {
    Object.assign(window, { player: createMotionCompositor({ container: document.body }, scene, { autoplay: false }) });
  },
});
