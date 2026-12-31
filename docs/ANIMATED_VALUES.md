# Animated values

Use the motion entry point when an input or render loop owns the clock.
Pass times in milliseconds. Read the value after ticking the system.

```ts
import { AnimatedValue, AnimatedValueSystem, timing } from 'ludic-canvas/motion';

let now = 0;
const system = new AnimatedValueSystem(() => now);
const position = new AnimatedValue(system, 0);
const opacity = position.linear(0.01).clamp(0, 1);
const finished = position.animateTo(100, timing(200, 'linear'));
system.tick((now = 100)); // position.value is 50; opacity.value is 0.5
system.tick((now = 200));
await finished;
opacity.destroy();
position.destroy();
```

Calling `stop()`, `snapTo()` or starting a new animation interrupts a running
animation. Its promise rejects with `AnimationInterrupted`, which carries the
value and velocity in units per second. Destroy derived values before their
inputs. Set `system.reducedMotion` to a function returning the current preference.

For a compositor, pass a second constructor argument to receive command
batches. Send started and terminal events to `system.event` with the command's
handle and animation ID. Report a terminal event even on interruption.
The last reported position is available without waiting for the compositor.

## Bind to a component

Import `useAnimatedValue` from the main entry point or `ludic-canvas/core`.
Each component instance gets a value on its own root's clock.

```tsx
function Marker() {
  const x = useAnimatedValue(0);
  return <View style={{ width: 20, height: 20, background: '#fff', translateX: x }} onPress={() => x.snapTo(40)} />;
}
```

Bind a value or a derived expression to opacity, translateX, translateY
or uniform scale. The painter reads it directly rather than starting a
second transition. Switching back to a numeric style in a transaction
animates from the last painted sample. Hover and press overrides remain numeric. When manually
driving frames, pass times from the same clock as the host scheduler.
Unmounting interrupts pending animations and destroys the component's
value. Do not bind it in another root or after unmount.

### Follow a scroll region

Pass a writable value to `scrollValue` on a scrolling View, ScrollArea or
VirtualList. Each frame samples the clamped vertical offset in CSS pixels,
excluding elastic stretch. The same sample drives earlier siblings and
native scroll tiles, even when a scroll subscription queues another move.

```tsx
function Panel() {
  const y = useAnimatedValue(0);
  return (
    <View>
      <View style={{ width: 100, height: 4, background: '#80afff', opacity: y.linear(-0.01, 1).clamp(0, 1) }} />
      <ScrollArea label="Details" style={{ width: 300, height: 200 }} scrollValue={y}>
        <View style={{ height: 800 }} />
      </ScrollArea>
    </View>
  );
}
```

Use one value per region, in the same root. While attached, the scroll
region owns the value and interrupts any animation on it. Use a scroll
handle to move the viewport; assigning a value does not scroll the region.
The last sampled value remains available after the region detaches.

### Pointer velocity

The portable and native entry points re-export the motion API. For a browser
gesture, import `VelocityTracker` from `ludic-canvas/motion`. Create one tracker
per active pointer, call `reset()` on a new gesture, and feed
`addPosition(timeMs, x, y)` in logical coordinates. Its `velocity()` returns
`{ x, y }` in logical units per second for use as a spring or decay's initial
velocity. A pause of at least 40 ms between samples starts a new history.

### Delegate bindings to a host

A portable root delegates when the renderer provides layers, `bind` and
`animatedValues`, and the host provides `presentedTransforms` and `presentedValues`. Otherwise
values use the root frame clock. On a delegated root, pass each value
report to `ui.animatedValueEvent?.(report)` in order. This updates the
component's mirror and settles the promises returned by `animateTo`. A
native bridge can deliver these reports as `animatedValue` events instead.
Hosts that cannot accept the entire graph must omit the binding capability
before root creation. Roots using a separate scroll presentation stay local.
A failed submission preserves the last accepted bindings until a successful
retry. A live reduced-motion change finishes instant tracks. A zero animation
scale finishes all tracks.

Bindings apply to the local group. Translations use device pixels and
include any inherited inline scale. Uniform scale drives both axes unless
an axis has its own binding; use a numeric factor on the other channel to
multiply the bound value. Clamp each resulting scale axis at zero before presentation, including spring overshoot. Timeline tracks take precedence on the channels
they own. Keep simultaneous interaction effects on a wrapper to avoid
competing with a live binding on the same channel.

Return the last displayed scalar samples by handle through `presentedValues`
when local animation or retirement needs the current pose. A host using `LayerValuePlayer` can use its
`snapshot()` immediately after sampling. This includes derived handles;
do not substitute a pending command or the last lifecycle event.

The root sends source creation on mount and registers expressions only
when a layer first needs them. Expressions omitted by an accepted frame
are released and can be used again. Removing an owner disposes the hook immediately. The previous graph stays
alive until a replacement frame succeeds or the root is destroyed. Release
dependent expressions before destroying the source.
