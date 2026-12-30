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

## Retained host loops

A host implementing draw version 2 and motion version 1 may also advertise
`effectsVersion: 1`. With a command renderer, request
`{ version: 2, motion: true, decorations: true }` only for a compatible player.
Each active effect opens a dedicated layer. Its repeating keyframes start
with a negative delay matching the absolute clock. A geometry-only repaint
does not restart them. Dropping the layer ends the repeat. The two opacity
waves use cubic approximations; ring rotation, bar movement and shader angles
use linear intervals. Ring rotation also requires native arcs (`arcVersion: 1`
or `arcs: true`). Without them the painter updates the device-aligned spans.

A breathing subtree stays on the painter clock when opacity can cross the
input visibility threshold. That includes uncertain opacity during timeline
playback or a keyed return. Platform editors and separately presented
scroll contents also need painter updates: they read the inherited opacity
outside the animated layer. The visibility check is bounded; large trees
also fall back. An exiting branch cannot receive input. Its decorative
layers follow the retained content until the branch leaves the display list.

`LayerTimelinePlayer` resolves these changes at presentation time. In addition
to ordinary transforms and opacity, tag 11 on a glow means multiply its
premultiplied color by `1 + model * sin(glowPulse)` (radians); tag 12 on a
line means advance its dashes by `dashOffset` signed device pixels. The
model records disable automatic shader animation for these tags. Feed every
accepted submission into the same player before presenting samples, even
when skipping intermediate displays. Do not advertise this capability
for a renderer that only decodes layers or cannot run the repeats. This
path is tested with the portable player, not a device compositor.

## Interaction colors

A retained presenter may opt into `blends: true` (native bridge:
`blendVersion: 1` in addition to draw v2 and motion v1). The interaction
owner is a **node**, not necessarily an enclosing layer. Its hover, press
and focus clocks can drive multiple primitives, including a separately
layered glow. Words 17–20 hold the opposite premultiplied
RGBA endpoint; word 21 holds the owner ID. Word 22 carries hover (1),
press (2) or focus (3). Zero means ordinary paint. Word 23 records
whether the submitted color is the on endpoint (1) or off (0). When
combined with a content patch, word 23 retains the patch model instead:
pack word 22 as eight times the patch code plus the interaction code
plus four times the endpoint bit. Sample any base color before mixing
the interaction, and apply image/pulse multipliers to both endpoints.

Use one `LayerTimelinePlayer` per surface. Submit every model, sample at
display time and pass `takeAnimationEvents()` reports to
`root.animationEvent?.(event)` (native listen event type `animation`).
Completion retires outgoing geometry; interruption of a superseded run
does not retire the replacement. The root need not submit every display
frame. Do not advertise this capability without event delivery.
For a single solid View fill, an opacity-only hover or press can use a
temporary identity layer. Its opacity follows the state curve without
multiplying the fill twice: the placement layer keeps its transform but
uses neutral alpha. Its focus ring shares that fade during both focus
and release. Other multi-primitive views keep the local sampler. The
same applies to editors, fades crossing the hit threshold, inherited
painter translucency, competing opacity channels, presence effects and
geometry changes. A separately animated breathing layer can still wrap
the fade when their combined minimum stays above the hit threshold.
If the style becomes ineligible during a fade, the painter resumes the
same interaction clock rather than snapping to its target.

Other numeric interaction styles, overlapping hover and press colors, shaped
surface styles and roots with a scroll presentation stay on the local
sampler. This contract is tested with the portable player; it does not
imply device compositor support.
