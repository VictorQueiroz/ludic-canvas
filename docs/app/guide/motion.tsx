import { Code } from '../code.tsx';

export function Motion() {
  return (
    <>
      <p>
        Use the optional <code>ludic-canvas/motion</code> entry point to sample values from your own clock. No renderer
        or animation loop is created. Durations and elapsed times are in milliseconds.
      </p>
      <Code
        lang="typescript"
        title="Retarget a moving value"
      >{`import { sample, timing, spring } from 'ludic-canvas/motion';

const midway = sample(timing(200, 'linear'), 0, 100, 100);
// Change the target without discarding the current velocity.
const next = sample(spring(), midway.value, 150, 16, midway.velocity);`}</Code>
      <p>
        Use the returned <code>value</code> in the next frame. Stop sampling when <code>settled</code> is true. For
        sequences and parallel tracks, resolve the description with <code>resolveTimeline</code> and pass the result to{' '}
        <code>sampleTimeline</code>.
      </p>

      <h3>Continue a two-axis pan</h3>

      <p>
        Use <code>PanGlide</code> for an unbounded surface, not a scroll region with native inertia. Keep one mutable
        position object per surface. Use logical points for coordinates and deltas, and monotonic milliseconds from the
        same clock for all events and frames.
      </p>
      <Code
        lang="typescript"
        title="Gesture callbacks for an application-owned loop"
      >{`import { PanGlide } from 'ludic-canvas/motion';

const pan = new PanGlide();
const position = { x: 0, y: 0 };

function down(now: number) {
  pan.start(now);
}
function drag(dx: number, dy: number, now: number) {
  position.x += dx;
  position.y += dy;
  pan.track(dx, dy, now);
}
function up(now: number, reducedMotion: boolean) {
  return pan.release(position, now, reducedMotion);
}
function frame(now: number, reducedMotion: boolean) {
  const moving = pan.tick(position, now, reducedMotion);
  // Draw at position even on the final frame.
  return moving;
}`}</Code>

      <p>
        <code>release</code> and <code>tick</code> return whether another frame is needed. Pass the same position object
        to both. Replacing it, calling <code>stop()</code> on pointer cancellation or starting another gesture stops the
        old glide. Reduced motion defaults to false; pass your current preference at release and on each frame to stop
        without jumping.
      </p>

      <p>
        The tracker uses an 8 ms minimum sample interval, caps each axis at 3 points/ms and gives the new velocity 70%
        weight. It skips releases slower than 0.08 points/ms or more than 75 ms after the last sample. Remaining
        distance falls by a factor of <em>e</em> every 80 ms; each axis settles within half a point of its target.
      </p>
    </>
  );
}
