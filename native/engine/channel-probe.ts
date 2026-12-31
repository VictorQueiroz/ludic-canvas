import { AnimatedValue, AnimationInterrupted } from '../../src/runtime/motion/animated-value.ts';
import { AnimatedValueSystem, type AnimatedValueEvent } from '../../src/runtime/motion/values.ts';
import { Action, Phase, Channel, Style, Lifecycle, Batch } from '../../src/runtime/engine/wire.ts';
import { Mutations } from '../../src/runtime/engine/mutations.ts';
import { openEngine } from './adapter.ts';

export async function channelProbe(module: WebAssembly.Module) {
  const root = openEngine(module, 1, 68);
  if (!root) throw new Error('Motion unavailable');
  const edits = new Mutations();
  edits.create(1, 'view');
  edits.insert(1, 0);
  root.commit(edits.finish());
  let now = 0,
    calls = 0,
    bytes = 0;
  const events: AnimatedValueEvent[] = [];
  const advance = (command?: Uint8Array) => {
    calls++;
    const view = root.motion(now, command);
    if (!view) return;
    bytes += view.byteLength;
    for (let at = Batch.size; at < view.byteLength; at += Lifecycle.size) {
      const phase = Lifecycle.phase(view, at);
      const event: AnimatedValueEvent = {
        phase: phase === Phase.started ? 'started' : phase === Phase.interrupted ? 'interrupted' : 'completed',
        id: Lifecycle.id(view, at),
        handle: Lifecycle.handle(view, at),
        value: Lifecycle.position(view, at),
        velocity: Lifecycle.velocity(view, at),
      };
      events.push(event);
      system.event(event);
    }
  };
  const system = new AnimatedValueSystem(
    () => now,
    (commands) => {
      for (const cmd of commands) {
        if (cmd.op !== 'create' && cmd.op !== 'animate') throw new Error('Unexpected trace command');
        const data = new Uint8Array(Channel.size),
          view = new DataView(data.buffer);
        Channel.write(
          view,
          0,
          1,
          1,
          Style.translateX,
          cmd.handle,
          cmd.op === 'create' ? 0 : cmd.id,
          cmd.op === 'create' ? Action.snap : Action.spring,
          0,
          0,
          0,
          0,
        );
        Channel.setTarget(view, 0, cmd.op === 'create' ? cmd.value : cmd.target);
        advance(data);
      }
    },
  );
  try {
    const handle = new AnimatedValue(system, 0);
    const first = handle.animateTo(100, { type: 'spring' }).then(
      () => false,
      (e) => e instanceof AnimationInterrupted,
    );
    for (now = 1; now <= 40; now++) {
      advance();
      const before = calls;
      if (handle.value !== 0 || handle.velocity !== 0 || calls !== before || events.length !== 1)
        throw new Error('Unsolicited sample');
    }
    const second = handle.animateTo(-25, { type: 'spring' });
    now = 5000;
    advance();
    advance();
    const [, interrupted, restarted] = events;
    if (
      handle.isRunning ||
      !interrupted ||
      !restarted ||
      events.length !== 4 ||
      events.map((e) => e.phase + e.id).join() !== 'started1,interrupted1,started2,completed2' ||
      !interrupted.velocity ||
      interrupted.velocity !== restarted.velocity ||
      interrupted.value !== restarted.value ||
      !(await first) ||
      (await second).value !== -25 ||
      handle.value !== -25
    )
      throw new Error('Lost handoff');
    return { calls, bytes, events };
  } finally {
    root.dispose();
  }
}
