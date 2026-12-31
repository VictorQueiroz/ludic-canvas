---
'ludic-canvas': minor
---

Frames that change little cost less:

- Rows with text, images and clips are copied while they scroll by whole device pixels, and unchanged content inside layers is copied when a sibling changes.
- Scroll regions at rest, and everything around a natively scrolled region, are copied. A moving pointer repaints only the glows that follow it.
- Native text, text batches and lines outside their clip are not drawn.
- Native hosts can implement `readChangedLayouts` in their layout binding to report only the boxes that moved. The bundled host does.
- Settled styles and unchanged layers allocate less on each frame.

Scroll snapshots have `region` while a host scrolls the region natively: the id the host received with its geometry.

Commands submitted with unchanged layers now reuse a buffer, as other submissions did already. A renderer that keeps them past the next frame must copy them.
