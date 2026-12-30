---
'ludic-canvas': patch
---

Reuse Yoga layout and skip box readback on stable frames, paint-only updates and scrolling that does not change the mounted window. Frame profiles now report zero layout passes when boxes were reused.
