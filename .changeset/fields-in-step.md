---
'ludic-canvas': minor
---

With the `compositor` option, layers that contain text fields now keep moving while the page is busy, and the fields stay with the pixels around them. Such a layer is drawn on a canvas of its own while it moves, and the browser moves that canvas and the fields together. Typing, composition, the clipboard and focus continue during the motion.
