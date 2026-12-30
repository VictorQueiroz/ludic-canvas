# Replaying portable draw commands

A command renderer exposes `recording`. Other renderers may omit it.
During a frame, save the current `frame` and two `position` values around
a self-contained group of draws. In the very next frame, if the saved
frame number plus one equals the current frame number, call
`recording.replay(start, end)` to append that group. On false, paint it
normally. Save the new positions if you want to reuse it again.

Use `replayMoved(start, end, dx, dy, fixed)` for device-pixel translation.
Both line endpoints and nested clips move. A clip matching the fixed
parent rectangle stays in place. The caller must preserve the incoming
clip and restore it as appropriate, supply valid resource lifetimes,
and invalidate cached ranges when content, transforms or scale change.

Positions are local to one renderer and frame. Never mix positions from
different recordings. The writer alternates buffers and translates
texture indices into the new frame's resource table. This does not change
the draw stream version or extend the lifetime of borrowed submissions.
