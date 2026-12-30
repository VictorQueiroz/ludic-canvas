---
'ludic-canvas': patch
---

Reduce vertex uploads for dense RectBatch runs using WebGL 2 instancing or WebGL 1 with instancing and private vertex arrays. Smaller runs and unsupported contexts retain indexed drawing.
