import { vi } from 'vitest';
import { RecordingRenderer, LayerTimelinePlayer, LayerValuePlayer } from '../../src/core.ts';
import { LayerSnapshots } from './layer-snapshots.ts';
import { createMotionHarness } from './motion-harness.ts';
import { present } from '../../src/present.ts';

type Target = Parameters<LayerSnapshots['layer']>[0];

/** Model submissions and compositor samples use separate decoders. Neither implies a GPU presentation. */
export function createRetainedHarness() {
  const model = new LayerSnapshots();
  const presented = new LayerSnapshots();
  const values = new LayerValuePlayer();
  const player = new LayerTimelinePlayer(values);
  const transactions: unknown[] = [];
  let reject = false;
  const renderer = new RecordingRenderer({
    version: 2,
    motion: true,
    timelines: true,
    values(commands) {
      const time = ui.clock.now();
      transactions.push({ timeMs: time, commands });
      values.apply(commands, time);
    },
  });
  const record = renderer.submit;
  const submit = vi.spyOn(renderer, 'submit').mockImplementation((frame) => {
    const { time, bindings, animations, timelines } = frame;
    transactions.push({ time, bindings, animations, timelines, rejected: reject });
    if (reject) {
      reject = false;
      throw new Error('Rejected test submission');
    }
    record(frame);
    player.submit(renderer.frame);
    model.read(renderer.frame);
  });
  const dispose = renderer.dispose.bind(renderer);
  const release = vi.spyOn(renderer, 'dispose').mockImplementation(() => {
    dispose();
    player.clear();
    model.clear();
    presented.clear();
  });
  const ui = createMotionHarness({
    renderer,
    retainFrame: true,
    presentedTransforms: () => undefined,
    presentedValues: () => values.snapshot(),
  });
  return {
    ...ui,
    transactions,
    rejectNext() {
      reject = true;
    },
    layer: (target: Target) => model.layer(target),
    present(target: Target, time: number) {
      ui.clock.set(time);
      const frame = player.sample(time);
      if (!frame) throw new Error('No accepted frame');
      presented.read(frame);
      for (const event of values.takeEvents()) present(ui.root.animatedValueEvent, 'animatedValueEvent')(event);
      for (const event of player.takeAnimationEvents()) present(ui.root.animationEvent, 'animationEvent')(event);
      for (const event of player.takeEvents()) present(ui.root.timelineEvent, 'timelineEvent')(event);
      return presented.layer(target);
    },
    destroy() {
      try {
        ui.destroy();
      } finally {
        submit.mockRestore();
        release.mockRestore();
      }
    },
  };
}
