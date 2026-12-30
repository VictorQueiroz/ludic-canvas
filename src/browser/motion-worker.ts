import { presentScene, type SceneCommand, type StartScene } from './motion-scene.ts';

let send: ((command: SceneCommand) => void) | undefined;
self.onmessage = ({ data }: MessageEvent<StartScene | SceneCommand>) => {
  if (data.type === 'start') send = presentScene(data.canvas, data.scene);
  else send?.(data);
};
// Do not take ownership of the canvas unless both the clock and drawing context exist.
self.postMessage(typeof requestAnimationFrame === 'function' && Boolean(new OffscreenCanvas(1, 1).getContext('2d')));
