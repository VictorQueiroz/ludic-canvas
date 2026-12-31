---
'ludic-canvas': minor
---

Keep application motion canvases local unless they provide a recovery callback. Pass a container to let the compositor manage its own canvas and replace it after worker failure.
