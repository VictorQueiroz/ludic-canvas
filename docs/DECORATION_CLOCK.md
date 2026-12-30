# Decorative motion

Breathing, glow pulses, moving dashes and indeterminate progress share a
root clock. Each uses elapsed frame milliseconds divided by the current
animation scale. A scale of two halves their speed. A root changes scale
by sampling that absolute phase, not by restarting each item. This keeps
newly revealed rows aligned with rows already on screen.

Breathing multiplies opacity by `1 - amplitude * (0.5 + 0.5 * sin(1.3 * t + id))`.
Glow intensity uses `1 + pulse * sin(2.2 * t + id)`, where `t` is loop seconds.
Dash travel is signed; changing direction preserves the dash length.
Reduced motion rests these decorative effects but keeps an indeterminate
ring turning and pulses a full-width bar. A zero scale stops all five.
A retaining root still checks mutable line endpoints before skipping paint.

A renderer using `begin` time **only** for these shaders may set
`shaderClock: true` to receive the scaled time in seconds. WebGL and WebGPU
take this path so time alone does not change vertex data. Other renderers
keep the original timestamp, including recording and host timeline clocks.
The painter adjusts the dash speed and pulse phase in their commands.
