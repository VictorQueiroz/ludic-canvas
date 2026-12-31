---
'ludic-canvas': minor
---

Add `ui.frames` to browser roots created with `autoStart: false`. `subscribe()` reports when the next frame would differ from the last one, so an application can stop drawing while nothing changes. `request()` asks for a frame after a change the root cannot see.

Content outside its scroll region or clip is no longer walked on each frame, so scrolling a long page costs about as much as drawing the visible part of it.
