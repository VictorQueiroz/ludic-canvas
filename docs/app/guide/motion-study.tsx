import { Code } from '../code.tsx';

export function MotionStudy() {
  return (
    <>
      <p>
        On the <a href="/">overview</a>, choose Orbit, Wave or Knot to pause on a shape. Each blade is a rounded
        rectangle. A single timeline moves all 256 by interpolating translation, scale and rotation. Staggered holds
        ripple through each change of shape.
      </p>

      <p>
        Give the compositor a fresh canvas, separate from your UI root. A supplied canvas stays local unless you pass a
        recoverCanvas callback. Pass {'{'} container {'}'} instead to let the library create and recover its own canvas.
        Resize the surface with its container, pause offscreen, and destroy it on teardown. A transferred canvas cannot
        be reused.
      </p>

      <Code lang="typescript" title="One blade">{`import { createMotionCompositor } from 'ludic-canvas';

const player = createMotionCompositor(canvas, {
  width: 240, height: 180, loop: true,
  layers: [{ id: 0, x: 120, y: 90, width: 128, height: 3, background: '#c3f185' }],
  timeline: { type: 'step', tracks: [{
    layer: 0, property: 'rotation', from: 0, to: Math.PI,
    spec: { type: 'timing', curve: 'linear', duration: 3000 },
  }] },
});
player.resize(canvas.clientWidth, canvas.clientHeight, devicePixelRatio);
// On teardown: player.destroy();`}</Code>

      <p>
        <a href="https://github.com/VictorQueiroz/ludic-canvas/blob/main/docs/study.ts">
          Read the full timeline source ↗
        </a>
      </p>
    </>
  );
}
