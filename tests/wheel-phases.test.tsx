import { test, expect } from 'vitest';
import { View, type PlatformEvent, type UIWheelEvent } from '../src/core.ts';
import { createMotionHarness } from './support/motion-harness.ts';

test('wheel listeners receive independent finger and momentum phases, including stationary boundaries', async ({
  onTestFinished,
}) => {
  const ui = createMotionHarness();
  onTestFinished(() => ui.destroy());
  const seen: string[] = [];
  const listen = (name: string) => (event: UIWheelEvent) => {
    seen.push([name, event.phase, event.momentumPhase, event.deltaY].join(':'));
  };
  await ui.render(
    <View style={{ width: 120, height: 80 }} onWheel={listen('outer')}>
      <View style={{ width: 120, height: 80 }} onWheel={listen('inner')} />
    </View>,
  );
  type Wheel = Extract<PlatformEvent, { type: 'wheel' }>;
  const wheel = (part: Partial<Wheel>) =>
    ui.host.dispatch({
      type: 'wheel',
      x: 30,
      y: 30,
      deltaX: 0,
      deltaY: 0,
      deltaZ: 0,
      deltaMode: 0,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      defaultPrevented: false,
      preventDefault() {},
      stopPropagation() {},
      ...part,
    });
  wheel({ phase: 'mayBegin' });
  wheel({ phase: 'began', deltaY: -1 });
  wheel({ phase: 'ended', momentumPhase: 'began' });
  wheel({ momentumPhase: 'changed', deltaY: -2.5 });
  wheel({ momentumPhase: 'cancelled' });
  wheel({ deltaMode: 1, deltaY: 3 });
  expect(seen).toEqual(
    [
      'mayBegin:none:0',
      'began:none:-1',
      'ended:began:0',
      'none:changed:-2.5',
      'none:cancelled:0',
      'none:none:3',
    ].flatMap((part) => ['inner:' + part, 'outer:' + part]),
  );
});
