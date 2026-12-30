# Host timeline sidecars

A portable producer can send timeline commands in the **same submission** as
its layers. Only opt in when the receiver runs a clock. This low-level protocol
does not automatically move React timelines off the root.

```ts
import { CommandRenderer, LayerTimelinePlayer } from 'ludic-canvas/core';

const player = new LayerTimelinePlayer(); // one per surface
const writer = new CommandRenderer((frame) => player.submit(frame), {
  version: 2,
  timelines: true,
});
// Between begin() and end(), write the model layers, then call
// writer.timeline!(command) for each command in order.
function refresh(nowMs: number) {
  const frame = player.sample(nowMs);
  if (frame) present(frame);
  for (const event of player.takeEvents()) reportToProducer(event);
  return player.running(); // schedule another display refresh if true
}
```

Use the same monotonic origin for both clocks. Draw timestamps are **seconds**;
sample times, seeks and event positions are **milliseconds**. Submit every frame
once, in order. A sidecar contains `TimelineCommand` data from
`ludic-canvas/motion`; it is not part of a cached layer. A rejected submission
must be retried with all its commands. The player returns owned, expanded
display lists without sidecars, so presenting again never replays a command.

Give each target its own stable layer ID. Commands replace layer header fields,
not the layer's x/y layout origin. Explicit transform components override a
whole transform. Use track units to convert translations and radii into device
pixels and opacity into local group alpha. A background track requires a solid
background filling the layer as its first rectangle, after any clip or glow. Cancel a
timeline when its target is removed: simply omitting a layer does not stop
the clock. Finished timelines hold their final values until cancelled. Drain
events after submissions and refreshes. Call `clear()` on teardown to release
the model, clear retained lists and enqueue cancellation events.

Native bridges require **all** of `drawVersion === 2`, `motionVersion === 1`
and `timelineVersion === 1`. A nonempty timeline sidecar adds three trailing
arguments to the seven-argument submit: `null, null, timelines`. The two
reserved positions are for animation transactions and bindings. Other calls
keep their original arity. The bundled macOS proof host does **not** advertise
timeline playback.
