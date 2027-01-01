import { Code } from '../code.tsx';

export function Presence() {
  return (
    <>
      <p>
        Spread a transition on the element you conditionally render. Keep its parent mounted. On removal, the siblings
        reflow immediately. The departing subtree still paints but no longer receives input, focus or accessibility
        actions.
      </p>
      <p>
        React still runs cleanup on removal. Keep resources needed by the exit in a surviving parent. For example, call{' '}
        <code>useLiveImage</code> in that parent and pass its <code>src</code> to the departing Image. A hook inside the
        departing subtree releases its texture before the exit can draw it.
      </p>
      <p>
        Put <code>exit</code> on the subtree while it is visible. This lets the painter save the last painted rectangle
        columns, palette, text rows and line endpoints before a producer reuses them. A packed batch under an exit
        therefore costs extra storage proportional to the rows in the batch. If you add the exit and remove the branch
        in the same commit cycle, keep the buffers unchanged through removal.
      </p>
      <p>
        A returning element gets fresh controls and scroll ownership. Its animated properties resume, but Yoga places it
        in the current layout. With the exit armed, a rejected frame leaves the last accepted paint order and content.
        These saved visuals do not restore React state, callbacks or controls. An earlier child exit travels with its
        parent if the parent also leaves.
      </p>
      <Code title="Slide and fade a notice">{`import { View, combine, fade, slide } from 'ludic-canvas';

const reveal = combine(
  fade({ duration: 180, reducedMotion: 'crossfade' }),
  slide('bottom', { distance: 16 }),
);

function Notice({ open }: { open: boolean }) {
  return open ? <View key="notice" {...reveal}
    style={{ width: 160, height: 40, background: '#77e0ca' }} /> : null;
}`}</Code>
      <p>
        With the same key, component type and parent, returning before removal finishes resumes from the last painted
        pose. A different key starts independently.
      </p>
      <p>
        Use <code>{"move={{ type: 'spring', response: 300, dampingFraction: 0.8 }}"}</code> on a keyed row to animate a
        change in its position within the parent. Layout updates immediately. The row and its hit area travel together,
        and a new target preserves the spring’s velocity. Scrolling and viewport resizes do not start a move. Removing{' '}
        <code>move</code> leaves an active move running, even during the row’s own exit. If the parent exits instead,
        its children freeze in place within it. Reduced motion skips moves unless the spec sets{' '}
        <code>reducedMotion: 'keep'</code>.
      </p>
      <p>
        Use <code>{'asymmetric({ enter, exit })'}</code> for different poses. A slide defaults to the measured width or
        height. Later parts of <code>combine</code> override earlier fields, including timing.
      </p>
      <p>
        Specify milliseconds, <code>duration: 'platform'</code> or an <code>animation</code> spec. Use a finite exit:
        paused and endless tracks do not extend the lifetime. Reduced motion defaults to a stationary fade for these
        helpers, at platform duration for spatial effects. Legacy entry-only offsets still appear instantly. Use{' '}
        <code>instant</code> to skip a transition or <code>keep</code> to preserve it.
      </p>
    </>
  );
}
