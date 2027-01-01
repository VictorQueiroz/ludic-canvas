---
'ludic-canvas': minor
---

Let several roots share one WebGL context. `createUIHost()` returns a host that owns the context, shaders, font textures, compiled layout module and frame loop; pass it to each root as `createUI({ canvas, host, name })`. Browsers drop contexts beyond about 16, so pages with more roots no longer lose canvases. Each root keeps its own canvas, input, focus, accessibility and errors. `onSlowFrame` reports a slow root by name. Without a host, nothing changes.
