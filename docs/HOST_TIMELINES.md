# Host timeline sidecars

A portable producer can send timeline commands in the **same submission** as
its layers. Only opt in when the receiver runs a clock. For automatic
routing from a portable root, also supply `host.presentedTransforms()` with
the currently visible layer matrices in logical units. Exclude transparent
and collapsed branches. A renderer without either layer method, the timeline
method or a geometry provider uses ordinary root sampling.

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
arguments to the seven-argument submit: `animations ?? null, bindings ?? null,
timelines`. The bundled macOS proof host does **not** advertise motion playback.

## Layer animation transactions

Use `new CommandRenderer(frame => player.submit(frame), {version: 2, motion: true})`
with one `LayerTimelinePlayer` per surface. The corresponding bridge capability
is `drawVersion === 2 && motionVersion === 1`, independent of timeline or value
support. A transaction alone appends the animation array as argument eight.
Absent trailing sidecars are omitted, not replaced with empty arrays.

Between begin and end, draw the layer's **model** and call `writer.animate!` once
per changed property. For example, a layer whose opacity is now zero can fade
from one while its local content remains available:

```ts
writer.animate!({
  layer: 1,
  property: 'opacity',
  from: 1,
  target: 0,
  spec: { type: 'timing', duration: 200 },
  id: 7,
});
```

The host starts accepted changes at the submission timestamp. An active channel
retargets from its sampled presentation and carries velocity for springs, decay
and additive timing. An explicit velocity overrides the carried one. Provide
`from` on first use or playback starts at the target. For `moveX` and `moveY`,
`from` adds a displacement to any remaining movement. Explicit components
override a full transform. Bindings override transactions; timelines win over
both. No spec means cancel the old clock and use the new model immediately.
A resubmission without changes does not restart an animation. Settled channels
hold their endpoints until replaced or their layers disappear.

Drain `player.takeAnimationEvents()` after submissions, samples and teardown.
A change with a spec and an ID reports started, then completed or interrupted
once. Use distinct IDs to reject stale reports. Dropping the layer interrupts
its active channels. Keep fading layers until their own completion is reported.

For animated content, call `writer.patch!(kind, model)` immediately before each
affected primitive. Record full-width fill or progress rects and unmodulated
secondary images even at zero. Pass the scalar fraction as `model` for those
records, or padding for a focus ring. A determinate progress ring uses forty
line records: center x/y, radius and zero-based segment index in fields 1–4.
The expanded model stores the patch code times eight at field 22 and the
scalar model at field 23. Codes in order from 1 to 10 are radius, background,
color, borderColor, focusRing, tint, mix, fill, progressBar and progressRing.
Sampled lists contain ordinary geometry and colors ready for the renderer.

## Host animated values

A version 2 host can accept immediate scalar commands and bind their
results to retained layer channels. This low-level path does not change the
clock of a React root. Give each surface a separate player and command stream:

```ts
import { CommandRenderer, LayerTimelinePlayer, LayerValuePlayer } from 'ludic-canvas/core';
import { AnimatedValue, AnimatedValueSystem } from 'ludic-canvas/motion';

const values = new LayerValuePlayer();
const player = new LayerTimelinePlayer(values);
const writer = new CommandRenderer((frame) => player.submit(frame), {
  version: 2,
  values: (commands) => values.apply(commands, performance.now()),
});
const system = new AnimatedValueSystem(() => performance.now(), writer.animatedValues);
const x = new AnimatedValue(system, 0);
// Between begin() and end(), alongside the layer's commands:
writer.bind!({ handle: x.handle, layer: 2, channel: 'translateX', factor: 2 });
```

An immediate command batch is ordered. Commands at the same timestamp observe
the preceding animation's sampled velocity and any zero-duration completion,
as if submitted individually.

For tests, `new RecordingRenderer({ version: 2, recordValues: true })`
captures the immediate stream in `valueCommands` until disposal.

Each frame replaces **all** bindings, including when layers reuse content.
A factor maps the scalar to layer units (device pixels for translation,
radians for rotation). For a scroll-driven input, bind
`{ handle, scrollRegion, offset }` as well. On each host refresh call
`player.sample(nowMs, offsets)`, where `offsets` maps region IDs to CSS-pixel
offsets. Missing entries use the submitted offset. Scroll inputs are read
before derived expressions. A timeline overrides only its own channels.
Pass every report from `values.takeEvents()` to `system.event(report)` after
commands and samples, including the final interruptions after `player.clear()`.
Sample while `player.running()` or when a scroll offset or command changes.

A native bridge opts in with `drawVersion === 2`, `motionVersion === 1` and
`animatedValues(surface, commands)`. A submission with only value bindings
appends `null, bindings`; a submission without any sidecars keeps the old
arity. A timeline version is not required to animate values.

## Routing root timelines

A capable portable root submits each timeline and its controls together with
the target layers, including model layers that would normally be culled for
zero opacity or uniform scale. Uniform scale becomes two axis tracks for nonnegative timing curves. Springs,
keyframes and other scale tracks that can cross zero stay local so an
overshoot collapses the layer instead of reflecting it. With
`retainFrame` enabled, the root can skip painting while the host refreshes.
Use the same clock origin for the scheduler, frame calls and host refreshes.
Return each terminal event to `root.timelineEvent?.(event)` on the owning
surface; native listeners use events with `type: 'timeline'`. The registry
rejects superseded replies. Removing any target cancels the whole timeline.
After a synchronous submission rejection, retry the root frame: controls
are retired only on acceptance. Clear the player when destroying its surface.

To avoid mixing clock owners, the entire root switches back to local sampling
when a target cannot be represented faithfully. This includes lines, IDs outside
the draw protocol, disabled or breathing targets, separate axis scales and
flattened ancestors with opacity, scale or interaction effects. A device scale
change during playback also returns the root to local sampling. The handoff
cancels submitted host timelines and continues from their accepted controls;
it does not restart the animations or change hook ownership. Browser roots
and the bundled native proof host keep local playback.

## Routing view transitions

For ordinary views the portable root can submit style changes with the layer
model. The renderer must provide both layer methods, `animate` and `patch`,
and the host must supply `presentedTransforms`. Return the player's animation
events through `root.animationEvent?.(event)` in order. Only the matching
layer, property and run ID can release a channel. Repaint the root after a
rejected submission to retry the pending transaction.

A bound value still owns its channel. The other supported model changes
can run on the host, including opacity, translation, rotation, scale,
solid backgrounds, borders and fill. The first paint establishes the model.
A reversal starts from the current presentation, not the old target.

Keep a mixed transition together on the local clock. This includes views
with custom corner or edge treatments, gradients, glow, interaction styles,
presence or move effects, descendants of exiting containers, and tracks with custom endpoints such as decay or autoreverse.
Switches between uniform and per-axis scale and tracks that can cross zero
remain local to preserve clamping. On handoff the painter resumes the last
accepted clock, including when a style retargets in the same commit.
Separate scroll presentations also keep transitions local.
Host interaction fades use their own contract. The browser and bundled
proof host do not need to implement style transactions.
