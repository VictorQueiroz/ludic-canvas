---
'ludic-canvas': minor
---

An interface that is not changing now costs nothing: the automatic loop draws only when something changed, instead of every frame. Roots that share a game's `context` still draw every frame. After writing new values into a `RectBatch` in place, call `ui.frames.request()`. An application that calls `frame()` only when `ui.frames` asks should also call it after moving the canvas without resizing it.

Regions now scroll on the canvas by default and coast after a touch drag. Set `scrollMode: 'auto'` on `createUI` or a region for the earlier behavior, where the browser scrolls copied canvas tiles, and `touchMomentum={false}` to stop where the finger lifts.
