---
'ludic-canvas': minor
---

An interface that is not changing now costs nothing: the automatic loop draws only when something changed, instead of every frame. Roots that share a game's `context` still draw every frame. After writing new values into a `RectBatch` in place, or moving the canvas without resizing it, call `ui.frames.request()`.

Regions now scroll on the canvas by default and coast after a touch drag. Set `scrollMode: 'auto'` on `createUI` or a region for the earlier behavior, where the browser scrolls copied canvas tiles, and `touchMomentum={false}` to stop where the finger lifts.
