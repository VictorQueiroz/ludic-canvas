import { createMotionCompositor, type MotionScene } from 'ludic-canvas';

// Pass a dedicated container OR a fresh application canvas.
export function start(scene: MotionScene, container: HTMLElement, surface?: HTMLCanvasElement) {
  let canvas = surface;
  const player = canvas
    ? createMotionCompositor(canvas, scene, {
        recoverCanvas(previous) {
          canvas = previous.cloneNode(false) as HTMLCanvasElement;
          previous.replaceWith(canvas);
          // Rebind application listeners and observers here.
          return canvas;
        },
      })
    : createMotionCompositor({ container }, scene);
  player.resize(container.clientWidth, container.clientHeight, devicePixelRatio);
  return player; // Call destroy() when unmounting.
}
