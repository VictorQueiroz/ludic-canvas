import { Code } from '../code.tsx';

export function MotionCompositor() {
  return (
    <>
      <p>
        Use a separate, uninitialized canvas for a retained animation. Pass <code>{'{ container }'}</code> instead of a
        canvas to let the library create and remove a canvas and transfer it to a module worker when supported. The
        worker samples the timeline and draws its layers with OffscreenCanvas 2D, without a per-frame trip through React
        or the main thread. If workers are blocked or unsupported at startup the same renderer runs locally. Check{' '}
        <code>threaded</code> after initialization. This is separate from the UI root: it does not move Yoga, React,
        input or the UI renderer to the worker.
      </p>
      <Code lang="typescript" title="One rotating stroke">{`import { createMotionCompositor } from 'ludic-canvas';

const player = createMotionCompositor(canvas, {
  width: 320, height: 180, loop: true,
  layers: [{ id: 1, x: 160, y: 90, width: 108, height: 4,
             cornerRadius: 2, background: '#77e0ca' }],
  timeline: {
    type: 'step',
    tracks: [{
      layer: 1, property: 'rotation', from: 0, to: 2 * Math.PI,
      spec: { type: 'timing', duration: 3500, curve: 'linear' },
    }],
  },
});
player.resize(320, 180, devicePixelRatio);
// At unmount: player.destroy();`}</Code>
      <p>
        Layers have unique IDs and center coordinates. Use numeric channels for translation, scale, opacity, corner
        radius and rotation in radians; normalized anchors default to the center. Individual transform tracks override
        the corresponding fields of a combined transform track. Animated backgrounds use premultiplied RGBA tuples.
        Scenes are snapshotted once. Use <code>pause()</code>, <code>seek(ms)</code> and <code>play()</code> for
        playback. Reduced motion at creation suppresses playback, but not explicit seeks. Set CSS dimensions separately
        and call <code>resize</code> on size or pixel-ratio changes. Always call <code>destroy</code> on teardown. A
        supplied canvas stays local unless you provide <code>recoverCanvas(previous, error)</code>. This callback must
        return a fresh canvas and handle any DOM replacement. A transferred canvas cannot be reused. On worker failure a
        library-owned canvas is replaced automatically. Local recovery restores the last requested size, seek and play
        state, not the exact frame displayed by the worker.
      </p>
    </>
  );
}
