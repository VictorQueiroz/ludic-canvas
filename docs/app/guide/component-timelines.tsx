import { Code } from '../code.tsx';

export function ComponentTimelines() {
  return (
    <>
      <p>
        Give mounted primitives refs and bind their entrance and exit to one root clock. The root samples the timeline
        when it draws each frame, so the motion also moves the hit targets. No React render is needed for each sample.
      </p>
      <Code title="Reverse from the current position">{`import { useRef } from 'react';
import { View, useTimeline, sequence, animate, label, type NodeHandle } from 'ludic-canvas';

function Reveal({ open }: { open: boolean }) {
  const panel = useRef<NodeHandle>(null);
  const detail = useRef<NodeHandle>(null);
  const motion = { type: 'timing', duration: 180 } as const;
  useTimeline(() => sequence([
    animate(panel, { opacity: [0, 1], translateY: [12, 0] }, motion),
    label('detail'),
    animate(detail, { opacity: [0, 1] }, motion, { at: -60 }),
  ]), [], { active: open });
  return <View ref={panel} style={{ width: 180, height: 90, background: '#14243a' }}>
    <View ref={detail} style={{ width: 100, height: 4, background: '#78d6c2' }} />
  </View>;
}`}</Code>
      <p>
        Use <code>parallel</code> to start together, <code>stagger</code> to space starts, or <code>step</code> to group
        targets with individual specs. Animate opacity, translation, uniform scale and solid background color. Timelines
        snapshot the root’s duration, curve, spring, animation scale and motion preference at creation. Scale applies to
        timings, delays, offsets and stagger intervals; zero skips animation. Reduced motion skips movement unless
        explicitly kept. Later preference changes do not retime an existing timeline. The hook rebuilds on dependency
        changes; include each target’s identity if it can be replaced.
      </p>
      <p>
        Leave out <code>active</code> for manual playback or call <code>createTimeline</code> on already mounted refs.
        The handle starts paused. Use <code>seek</code> with milliseconds or a label, <code>speed</code> with a positive
        factor, and <code>play</code>, <code>pause</code> or <code>reverse</code>. Its <code>finished</code> promise
        resolves true at an endpoint, false on cancellation. Removing a target cancels the entire timeline. Until
        cancelled, a finished timeline holds its values. All targets must share a root.
      </p>
    </>
  );
}
