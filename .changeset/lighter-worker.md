---
'ludic-canvas': patch
---

Remove the code that moved text field elements with their layers, which nothing used since the canvas draws fields. The compositor's worker checks less on every frame.
