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
