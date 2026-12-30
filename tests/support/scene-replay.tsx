import { createScrollHandle, ScrollArea, View, VirtualList } from '../../src/core.ts';
import { createMotionHarness } from './motion-harness.ts';

type Scene = { card: number; selected: boolean } | { rows: string[] } | { list: true };
type Step = { time: number; root: 0 | 1; scene?: Scene; input?: Record<string, unknown> };
const linear = { type: 'timing', duration: 100, curve: 'linear' } as const;
// A trace step describes one application frame. Identical timestamps are
// deliberate: observe both sides of commits without advancing the clock.
export const interaction: Step[] = [
  { time: 0, root: 0, scene: { card: 0, selected: false } },
  { time: 0, root: 1, scene: { card: 10, selected: true } },
  { time: 0, root: 0, input: { type: 'pointermove', x: 10, y: 10 } },
  { time: 150, root: 0 },
  { time: 150, root: 0, input: { type: 'pointerdown', x: 10, y: 10, buttons: 1 } },
  { time: 300, root: 0 },
  { time: 300, root: 0, input: { type: 'pointerup', x: 10, y: 10 } },
  { time: 300, root: 0, scene: { card: 80, selected: true } },
  { time: 350, root: 0 },
  { time: 350, root: 0, scene: { card: 0, selected: true } },
  { time: 400, root: 0 },
  { time: 450, root: 0, input: { type: 'keydown', key: 'Tab' } },
  { time: 450, root: 0, input: { type: 'keydown', key: 'Enter' } },
  { time: 450, root: 0, input: { type: 'keyup', key: 'Enter' } },
  { time: 450, root: 1 },
];
export const rows: Step[] = [
  { time: 0, root: 0, scene: { rows: ['A', 'B'] } },
  { time: 0, root: 0, scene: { rows: ['B'] } },
  { time: 50, root: 0 },
  { time: 50, root: 0, scene: { rows: ['A', 'B'] } },
  { time: 150, root: 0 },
];
const touch = (time: number, type: string, y: number): Step => ({
  time,
  root: 0,
  input: { type, pointerType: 'touch', x: 20, y },
});
export const scroll: Step[] = [
  { time: 0, root: 0, scene: { list: true } },
  touch(0, 'pointerdown', 90),
  touch(50, 'pointermove', 40),
  touch(50, 'pointerup', 40),
  { time: 90, root: 0 },
  touch(90, 'pointerdown', 40),
  touch(90, 'pointercancel', 40),
  { time: 300, root: 0 },
  { time: 300, root: 0, input: { type: 'wheel', deltaMode: 1, deltaY: 3, x: 20, y: 40 } },
  { time: 340, root: 0 },
  { time: 340, root: 0, input: { type: 'wheel', deltaMode: 0, deltaY: 11, x: 20, y: 40 } },
  { time: 700, root: 0 },
];

function reference() {
  const ui = createMotionHarness();
  const events: string[] = [];
  const handle = createScrollHandle();
  function render(scene: Scene) {
    if ('rows' in scene)
      return (
        <VirtualList
          items={scene.rows}
          getItemKey={String}
          getItemLabel={String}
          getItemTransition={() => ({ exit: { opacity: 0, animation: linear }, move: linear })}
          label="Rows"
          itemHeight={20}
          style={{ width: 100, height: 80 }}
          rowStyle={{ background: '#ff6600' }}
          renderItem={() => null}
        />
      );
    if ('list' in scene)
      return (
        <ScrollArea
          label="List"
          touchMomentum
          smoothScrollSteps
          scrollHandle={handle}
          style={{ width: 200, height: 100, background: '#111' }}
        >
          <View style={{ height: 1200 }} />
        </ScrollArea>
      );
    return (
      <View
        focusable
        key="choice"
        id="choice"
        label="Choice"
        selected={scene.selected}
        move={linear}
        style={{ top: scene.card, width: 80, height: 30, background: '#000' }}
        hoverStyle={{ background: '#ffffff', opacity: 0.75 }}
        pressStyle={{ background: '#ff0000', opacity: 0.5 }}
        onFocus={() => events.push('focus')}
        onPress={() => events.push('press')}
      />
    );
  }
  return {
    destroy: ui.destroy,
    async step({ time, scene, input }: Step) {
      ui.clock.set(time);
      if (input)
        ui.host.dispatch({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 0, ...input, timeStamp: time });
      const frame = scene ? await ui.render(render(scene)) : ui.frame();
      return {
        boxes: ui.host.semantics.map(({ label, x, y, width, height }) => ({ label, x, y, width, height })),
        draw: frame.commands.slice(),
        focus: ui.root.focused?.().id,
        selection: ui.host.semantics.filter((item) => item.selected).map((item) => item.label),
        events: events.splice(0),
        offset: handle.getSnapshot().offset,
      };
    },
  };
}

export async function replay(trace: readonly Step[], create = reference) {
  const roots = [create(), create()] as const;
  try {
    const frames = [];
    for (const step of trace) frames.push({ root: step.root, time: step.time, ...(await roots[step.root].step(step)) });
    return frames;
  } finally {
    try {
      roots[0].destroy();
    } finally {
      roots[1].destroy();
    }
  }
}
